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

async function macImage(): Promise<PromptImage | undefined> {
  const file = join(tmpdir(), `ccish-clipboard-${process.pid}-${Date.now()}.png`);
  const script = [
    `set target to POSIX file "${file}"`,
    "set png to (the clipboard as «class PNGf»)",
    "set handle to open for access target with write permission",
    "set eof handle to 0",
    "write png to handle",
    "close access handle",
  ];
  try {
    await run(
      "osascript",
      script.flatMap((line) => ["-e", line]),
    );
    return existsSync(file) ? fromBuffer(readFileSync(file), "image/png") : undefined;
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
