import { describe, expect, it } from "vitest";
import { droppedItemsToSelectedFiles } from "./drop";

describe("composer dropped attachments", () => {
  it("turns non-image browser files into selected files and leaves raster images for image handling", async () => {
    const jsonFile = new File([JSON.stringify({ ok: true })], "config.json", {
      type: "application/json",
    });
    const imageFile = new File([new Uint8Array([0])], "screen.png", { type: "image/png" });

    const files = droppedItemsToSelectedFiles([
      { kind: "web-file", file: jsonFile },
      { kind: "web-file", file: imageFile },
    ]);

    expect(files.map(({ fileName, mimeType }) => ({ fileName, mimeType }))).toEqual([
      { fileName: "config.json", mimeType: "application/json" },
    ]);
    expect(await files[0]?.readBytes()).toEqual(new Uint8Array(await jsonFile.arrayBuffer()));
  });

  it("reads desktop paths lazily and leaves raster images for image handling", async () => {
    const windowsPath = "C:\\Users\\alice\\config.json";
    const posixPath = "/Users/alice/notes/readme.txt";
    const imagePath = "C:\\Users\\alice\\screen.png";
    const bytesByPath = new Map([
      [windowsPath, new Uint8Array([1, 2, 3])],
      [posixPath, new Uint8Array([4, 5])],
    ]);
    const readPaths: string[] = [];

    const files = droppedItemsToSelectedFiles(
      [
        { kind: "desktop-path", path: windowsPath },
        { kind: "desktop-path", path: imagePath },
        { kind: "desktop-path", path: posixPath },
      ],
      {
        runtime: {
          readDesktopFileBytes: async (path) => {
            readPaths.push(path);
            const bytes = bytesByPath.get(path);
            if (!bytes) {
              throw new Error(`Unexpected desktop read: ${path}`);
            }
            return bytes;
          },
        },
      },
    );

    expect(files.map(({ fileName, mimeType }) => ({ fileName, mimeType }))).toEqual([
      { fileName: "config.json", mimeType: "application/octet-stream" },
      { fileName: "readme.txt", mimeType: "application/octet-stream" },
    ]);
    expect(readPaths).toEqual([]);

    expect(await files[0]?.readBytes()).toEqual(new Uint8Array([1, 2, 3]));
    expect(await files[1]?.readBytes()).toEqual(new Uint8Array([4, 5]));
    expect(readPaths).toEqual([windowsPath, posixPath]);
  });

  it("keeps raster images when the consumer handles raw bytes itself", async () => {
    const imageFile = new File([new Uint8Array([0])], "screen.png", { type: "image/png" });

    const files = droppedItemsToSelectedFiles([{ kind: "web-file", file: imageFile }], {
      includeImages: true,
    });

    expect(files.map(({ fileName, mimeType }) => ({ fileName, mimeType }))).toEqual([
      { fileName: "screen.png", mimeType: "image/png" },
    ]);
    expect(await files[0]?.readBytes()).toEqual(new Uint8Array(await imageFile.arrayBuffer()));
  });

  it("keeps .opus, .ogg, and .m4a voice attachments as readable file drops on web and desktop", async () => {
    const opusFile = new File([new Uint8Array([1, 2])], "voice-note.opus", {
      type: "audio/ogg; codecs=opus",
    });
    const oggFile = new File([new Uint8Array([3, 4])], "memo.ogg", { type: "" });
    const m4aFile = new File([new Uint8Array([5, 6])], "meeting.m4a", { type: "audio/mp4" });

    const webFiles = droppedItemsToSelectedFiles([
      { kind: "web-file", file: opusFile },
      { kind: "web-file", file: oggFile },
      { kind: "web-file", file: m4aFile },
    ]);
    expect(webFiles.map(({ fileName, mimeType }) => ({ fileName, mimeType }))).toEqual([
      { fileName: "voice-note.opus", mimeType: "audio/ogg; codecs=opus" },
      { fileName: "memo.ogg", mimeType: "application/octet-stream" },
      { fileName: "meeting.m4a", mimeType: "audio/mp4" },
    ]);

    const desktopFiles = droppedItemsToSelectedFiles(
      [
        { kind: "desktop-path", path: "/Users/alice/Downloads/voice-note.opus" },
        { kind: "desktop-path", path: "/Users/alice/Downloads/memo.ogg" },
        { kind: "desktop-path", path: "/Users/alice/Downloads/meeting.m4a" },
      ],
      {
        runtime: {
          readDesktopFileBytes: async () => new Uint8Array([9, 9]),
        },
      },
    );
    expect(desktopFiles.map((file) => file.fileName)).toEqual([
      "voice-note.opus",
      "memo.ogg",
      "meeting.m4a",
    ]);
    expect(await Promise.all(desktopFiles.map((file) => file.readBytes()))).toEqual([
      new Uint8Array([9, 9]),
      new Uint8Array([9, 9]),
      new Uint8Array([9, 9]),
    ]);
  });
});
