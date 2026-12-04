import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { PromptImage } from "../core/prompt.ts";

/** Larger images are refused rather than sent. */
export const IMAGE_LIMIT_BYTES = 20 * 1024 * 1024;

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

function run(command: string, args: string[], encoding: "buffer" | "utf8" = "utf8"): Promise<Buffer | string> {
  return new Promise((resolveRun, reject) => {
    execFile(command, args, { encoding, timeout: 5000, maxBuffer: IMAGE_LIMIT_BYTES + 1024 }, (error, stdout) =>
      error ? reject(error) : resolveRun(stdout),
    );
  });
}

function fromBuffer(data: Buffer, mimeType: string): PromptImage | undefined {
  if (data.length === 0 || data.length > IMAGE_LIMIT_BYTES) return undefined;
  return { mimeType, data: data.toString("base64") };
}

/**
 * Reads an image from macOS's NSPasteboard via JXA.
 *
 * Legacy AppleScript `the clipboard as «class PNGf»` fails with -1700 whenever apps such as
 * Chromium or Electron also place HTML / custom web types on the pasteboard, or when
 * only TIFF/JPEG or a Finder file URL is present. Reading NSPasteboard directly sees every flavor.
 */
const MAC_CLIPBOARD_IMAGE_SCRIPT = `
ObjC.import("AppKit");
function isPresent(v) {
  return v != null && (typeof v.isNil !== "function" || !v.isNil());
}
function run(argv) {
  const outFile = argv[0];
  const limit = Number(argv[1]);
  const pb = $.NSPasteboard.generalPasteboard;
  const rawTypes = ObjC.deepUnwrap(pb.types);
  if (!Array.isArray(rawTypes) || rawTypes.length === 0) return "";
  const types = new Set(rawTypes);

  const rawFormats = [
    ["public.png", "image/png"],
    ["public.jpeg", "image/jpeg"],
    ["com.compuserve.gif", "image/gif"],
    ["org.webmproject.webp", "image/webp"],
  ];

  // If a file was copied in Finder, prefer its resolved path before falling back to TIFF
  // (Finder also puts the file's icon as TIFF on the pasteboard).
  const fileUrlStr = types.has("public.file-url") ? pb.stringForType("public.file-url") : null;
  const hasFileUrl = isPresent(fileUrlStr);
  if (hasFileUrl) {
    const url = $.NSURL.URLWithString(fileUrlStr);
    const resolved = isPresent(url) ? url.filePathURL : null;
    if (isPresent(resolved)) {
      const path = ObjC.unwrap(resolved.path);
      if (path) {
        const direct = rawFormats.find(([uti]) => types.has(uti));
        if (direct) {
          const data = pb.dataForType(direct[0]);
          if (isPresent(data) && Number(data.length) > 0 && Number(data.length) <= limit) {
            if (data.writeToFileAtomically(outFile, true)) {
              return JSON.stringify({ kind: "file", path, fallbackMime: direct[1] });
            }
          }
        }
        return JSON.stringify({ kind: "file", path });
      }
    }
  }

  for (const [uti, mimeType] of rawFormats) {
    if (!types.has(uti)) continue;
    const data = pb.dataForType(uti);
    if (!isPresent(data)) continue;
    const len = Number(data.length);
    if (len === 0 || len > limit) continue;
    if (data.writeToFileAtomically(outFile, true)) {
      return JSON.stringify({ kind: "written", mimeType });
    }
  }

  // Only convert TIFF when the clipboard does not hold a copied non-image Finder file (whose TIFF is its icon).
  if (!hasFileUrl && types.has("public.tiff")) {
    const tiff = pb.dataForType("public.tiff");
    if (isPresent(tiff)) {
      const rep = $.NSBitmapImageRep.imageRepWithData(tiff);
      if (isPresent(rep)) {
        const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
        if (isPresent(png)) {
          const len = Number(png.length);
          if (len > 0 && len <= limit && png.writeToFileAtomically(outFile, true)) {
            return JSON.stringify({ kind: "written", mimeType: "image/png" });
          }
        }
      }
    }
  }

  return "";
}
`.trim();

/** Resolves the JSON output of the macOS NSPasteboard reader into a PromptImage. */
export function resolveMacClipboardImage(rawOutput: string, tempFile: string): PromptImage | undefined {
  const trimmed = rawOutput.trim();
  if (!trimmed) return undefined;
  let parsed: { kind?: string; path?: string; mimeType?: string; fallbackMime?: string };
  try {
    parsed = JSON.parse(trimmed) as { kind?: string; path?: string; mimeType?: string; fallbackMime?: string };
  } catch {
    return undefined;
  }
  if (parsed.kind === "file" && typeof parsed.path === "string") {
    const fromFile = readImageFile(parsed.path);
    if (fromFile) return fromFile;
    if (typeof parsed.fallbackMime === "string" && existsSync(tempFile)) {
      return fromBuffer(readFileSync(tempFile), parsed.fallbackMime);
    }
    return undefined;
  }
  if (parsed.kind === "written" && typeof parsed.mimeType === "string" && existsSync(tempFile)) {
    return fromBuffer(readFileSync(tempFile), parsed.mimeType);
  }
  return undefined;
}

async function macImage(): Promise<PromptImage | undefined> {
  const file = join(tmpdir(), `ccish-clipboard-${process.pid}-${Date.now()}.img`);
  try {
    const output = (await run("osascript", [
      "-l",
      "JavaScript",
      "-e",
      MAC_CLIPBOARD_IMAGE_SCRIPT,
      "--",
      file,
      String(IMAGE_LIMIT_BYTES),
    ])) as string;
    return resolveMacClipboardImage(output, file);
  } catch {
    // The clipboard holds no image.
    return undefined;
  } finally {
    rmSync(file, { force: true });
  }
}

async function linuxImage(): Promise<PromptImage | undefined> {
  const attempts: [string, string[]][] = [
    ["wl-paste", ["--no-newline", "--type", "image/png"]],
    ["xclip", ["-selection", "clipboard", "-t", "image/png", "-o"]],
  ];
  for (const [command, args] of attempts) {
    try {
      const data = (await run(command, args, "buffer")) as Buffer;
      const image = fromBuffer(data, "image/png");
      if (image) return image;
    } catch {
      // Not installed, or no image on the clipboard.
    }
  }
  return undefined;
}

/** The text on the system clipboard, for Ctrl+V; terminals paste with their own key. */
export async function readClipboardText(platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  const attempts: [string, string[]][] =
    platform === "darwin"
      ? [["pbpaste", []]]
      : platform === "linux"
        ? [
            ["wl-paste", ["--no-newline"]],
            ["xclip", ["-selection", "clipboard", "-o"]],
          ]
        : [];
  for (const [command, args] of attempts) {
    try {
      const text = (await run(command, args)) as string;
      if (text) return text;
    } catch {
      // Not installed, or the clipboard is empty.
    }
  }
  return undefined;
}

/** The image on the system clipboard, if there is one. */
export async function readClipboardImage(
  platform: NodeJS.Platform = process.platform,
): Promise<PromptImage | undefined> {
  if (platform === "darwin") return macImage();
  if (platform === "linux") return linuxImage();
  return undefined;
}

/**
 * The image file a paste names, as a terminal pastes a file dragged onto it: one path, possibly
 * quoted or with backslash-escaped spaces.
 */
export function imagePathFromPaste(text: string, cwd: string): string | undefined {
  let path = text.trim();
  if (!path || path.includes("\n")) return undefined;
  const quoted = /^(['"])(.*)\1$/u.exec(path);
  if (quoted) path = quoted[2] ?? "";
  else path = path.replace(/\\(.)/gu, "$1");
  if (path.startsWith("file://")) {
    try {
      path = decodeURIComponent(new URL(path).pathname);
    } catch {
      return undefined;
    }
  }
  if (path.startsWith("~/")) path = join(homedir(), path.slice(2));
  if (!IMAGE_TYPES[extname(path).toLowerCase()]) return undefined;
  const absolute = path.startsWith("/") ? path : join(cwd, path);
  try {
    return statSync(absolute).isFile() ? absolute : undefined;
  } catch {
    return undefined;
  }
}

export function readImageFile(path: string): PromptImage | undefined {
  const mimeType = IMAGE_TYPES[extname(path).toLowerCase()];
  if (!mimeType) return undefined;
  try {
    return fromBuffer(readFileSync(path), mimeType);
  } catch {
    return undefined;
  }
}
