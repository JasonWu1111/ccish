import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { SessionController } from "../cli/controller.ts";
import { App } from "./App.tsx";

const PNG = { mimeType: "image/png", data: "iVBORw==" };

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 30));
}

function mount(options: { acceptsImages?: boolean; readClipboardImage: () => Promise<typeof PNG | undefined> }) {
  const controller = new SessionController();
  return render(
    <App
      controller={controller}
      services={{ readClipboardImage: options.readClipboardImage }}
      info={{
        agentName: "TestAgent",
        agentDetail: "1.0.0",
        cwd: "/w",
        displayCwd: "/w",
        nativeCommands: [],
        acceptsImages: options.acceptsImages ?? true,
      }}
    />,
  );
}

describe("App image pasting", () => {
  it("reads the clipboard image on an empty bracketed paste (Cmd+V in Warp)", async () => {
    const readClipboardImage = vi.fn(async () => PNG);
    const app = mount({ readClipboardImage });
    try {
      await tick();
      app.stdin.write("\x1b[200~\x1b[201~");
      await tick();
      expect(readClipboardImage).toHaveBeenCalledTimes(1);
      expect(app.lastFrame()).toContain("[Image #1]");
    } finally {
      app.unmount();
    }
  });

  it("reads the clipboard image on Kitty Ctrl+V and Super+V sequences", async () => {
    const readClipboardImage = vi.fn(async () => PNG);
    const app = mount({ readClipboardImage });
    try {
      await tick();
      app.stdin.write("\x1b[118;5u");
      await tick();
      app.stdin.write("\x1b[118;9u");
      await tick();
      expect(readClipboardImage).toHaveBeenCalledTimes(2);
      expect(app.lastFrame()).toContain("[Image #1][Image #2]");
    } finally {
      app.unmount();
    }
  });

  it("does not read clipboard images when the agent does not accept images", async () => {
    const readClipboardImage = vi.fn(async () => PNG);
    const app = mount({ acceptsImages: false, readClipboardImage });
    try {
      await tick();
      app.stdin.write("\x1b[200~\x1b[201~");
      await tick();
      expect(readClipboardImage).not.toHaveBeenCalled();
      expect(app.lastFrame()).not.toContain("[Image #1]");
    } finally {
      app.unmount();
    }
  });
});
