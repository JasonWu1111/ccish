/** An image attached to a message; `data` is base64. */
export interface PromptImage {
  mimeType: string;
  data: string;
  /** The placeholder that stands for it in the message text, such as `[Image #1]`. */
  label?: string;
}

/** A file or directory a message mentions with `@`. */
export interface PromptMention {
  /** Absolute path. */
  path: string;
  /** The path as written after `@`. */
  label: string;
  directory: boolean;
  /** Lines in the file, shown in the transcript. */
  lines?: number;
}

/** One message from the user. */
export interface PromptInput {
  text: string;
  images?: PromptImage[];
  mentions?: PromptMention[];
}

/** What the transcript shows of something attached to a user message. */
export interface Attachment {
  kind: "image" | "file" | "directory";
  /** The image placeholder or the mentioned path. */
  label: string;
  lines?: number;
}

export function attachmentsOf(input: PromptInput): Attachment[] {
  return [
    ...(input.images ?? []).map((image, index) => ({
      kind: "image" as const,
      label: image.label ?? `[Image #${index + 1}]`,
    })),
    ...(input.mentions ?? []).map(
      (mention): Attachment => ({
        kind: mention.directory ? "directory" : "file",
        label: mention.label,
        ...(mention.lines !== undefined ? { lines: mention.lines } : {}),
      }),
    ),
  ];
}
