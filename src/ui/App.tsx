import { basename } from "node:path";
import { Box, Static, Text, useApp, useCursor, useInput, usePaste, useWindowSize } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ModeStyle } from "../agents/types.ts";
import type { PrintedCommand, SessionController } from "../cli/controller.ts";
import type { HistoryEntry, HistoryStore } from "../cli/history.ts";
import type { ConfigValueNote, SessionSummary } from "../core/events.ts";
import type { PromptImage, PromptInput, PromptMention } from "../core/prompt.ts";
import { type Answer, formatAnswers } from "../core/question.ts";
import { runningInBackground, type ToolItem, type Transcript } from "../core/transcript.ts";
import { cleanOutput, visibleWidth, wrapStyled } from "./ansi.ts";
import { type Block, settledCount, toBlocks } from "./blocks.ts";
import {
  contextReport,
  effortOption as findEffortOption,
  modelOption as findModelOption,
  helpReport,
  menuCommands,
  type NativeCommandInfo,
  resolveInput,
} from "./commands.ts";
import {
  backspace,
  backspacePlaceholder,
  commandQuery,
  continuesLine,
  deleteForward,
  deleteWordBefore,
  deleteWordLeft,
  type EditorState,
  EMPTY_EDITOR,
  editField,
  expandPastes,
  fromText,
  insert,
  type Kill,
  killToLineEnd,
  killToLineStart,
  lineEnd,
  lineStart,
  moveCursor,
  moveVertical,
  normalizePaste,
  type PastedText,
  pasteLabel,
  shouldCollapse,
  toStart,
  wordLeft,
  wordRight,
} from "./input.ts";
import { acceptMention, type MentionToken, mentionAt, pathQuery, suggestEntries, suggestPaths } from "./mentions.ts";
import {
  type DiffFile,
  type DiffPanelState,
  diffViewRoom,
  diffViewRows,
  renderAddDirConfirm,
  renderAddDirInput,
  renderDiffPanel,
  renderHandoffConfirm,
  renderTasksPanel,
  type TasksPanelState,
  type TaskView,
  taskRows,
} from "./panels.ts";
import {
  assistantParts,
  cardRows,
  formatAge,
  formatDuration,
  type HeaderLogoRow,
  inputTextWidth,
  joinParts,
  modeStyleFor,
  type QuestionCardState,
  questionCardView,
  type RenderContext,
  renderBlock,
  renderCommandMenu,
  renderFooter,
  renderHeader,
  renderInput,
  renderMentionMenu,
  renderOptionPicker,
  renderPermission,
  renderPlan,
  renderQueued,
  renderSessionPicker,
  renderWorking,
  type TranscriptPart,
} from "./render.ts";
import tokens from "./style-tokens.json" with { type: "json" };

export interface AppInfo {
  agentName: string;
  agentDetail: string;
  cwd: string;
  displayCwd: string;
  modeStyles?: Readonly<Record<string, ModeStyle>>;
  /** Commands that open the agent's own interface. */
  nativeCommands: readonly NativeCommandInfo[];
  /** The user enters such a command in the agent's interface; ccish does not type it in. */
  nativeUntyped?: boolean;
  /** The agent accepts images in messages. */
  acceptsImages?: boolean;
  /** The agent lists and loads saved sessions, so `/resume` is offered. */
  canResume?: boolean;
  /** Directories can join the running session, so `/add-dir` is offered. */
  canAddDirectory?: boolean;
  /** The agent's mark for the top of the transcript. */
  logo?: readonly HeaderLogoRow[];
  /** Saved sessions to choose from before any session starts (`--resume` without an id). */
  startupSessions?: readonly SessionSummary[];
}

/** I/O the interface needs, supplied by the CLI so the interface itself does none. */
export interface AppServices {
  history?: HistoryStore;
  /** The image on the system clipboard, read on Ctrl+V. */
  readClipboardImage?(): Promise<PromptImage | undefined>;
  /** The clipboard's text, pasted on Ctrl+V when it holds no image. */
  readClipboardText?(): Promise<string | undefined>;
  /** The image a paste names by its file path, as dragging an image file onto the terminal pastes. */
  imageFromPaste?(text: string): PromptImage | undefined;
  /** Paths offered after `@`; directories end in `/`. */
  listFiles?(): Promise<readonly string[]>;
  /** Entry names of a directory an `@` path names (such as `../` or `~/`); directories end in `/`. */
  listDirectory?(directory: string): Promise<readonly string[]>;
  /** The files and directories a message mentions with `@`. */
  resolveMentions?(text: string): PromptMention[];
  /** Called on every key and paste; the idle notification waits for the user to stop. */
  onActivity?(): void;
  /** Runs a command of the agent's own interface without it, for commands that only print a result. */
  runPrinted?(command: string, signal: AbortSignal): Promise<PrintedCommand>;
  /** Renames the session in the agent's own records; resolves whether the agent then has the name. */
  renameSession?(name: string, signal: AbortSignal): Promise<boolean>;
  /**
   * Fresh notes for the values of a config option of this category, such as how busy each model is,
   * read when its picker opens; undefined when there are none.
   */
  readOptionNotes?(category: string): Promise<Readonly<Record<string, ConfigValueNote>> | undefined>;
  /** Copies text to the system clipboard and keeps it in a file too; says what it managed. */
  copyText?(text: string): Promise<{ copied: boolean; file?: string }>;
  /** The working directory's uncommitted changes against HEAD, or why there are none to show. */
  gitChanges?(): Promise<{ files: DiffFile[] } | { message: string }>;
  /** A changed file's text at HEAD (null when new) and in the working directory. */
  gitFileTexts?(path: string): Promise<{ oldText: string | null; newText: string }>;
  /**
   * Resolves a typed directory path: `exists` is false when there is no directory there, `covered`
   * true when the session's workspace already includes it.
   */
  checkDirectory?(path: string): { path: string; exists: boolean; covered: boolean };
  /** Runs once the session chosen in the startup list has loaded, for options such as `--model`. */
  afterStartupResume?(): Promise<void>;
}

/** The question card, with the answers given so far. */
interface QuestionCard extends QuestionCardState {
  toolId: string;
  /** The running turn waits on these questions; the answers go back to it rather than as a message. */
  requestId?: string;
  answers: Answer[];
  /** When the card appeared; keys typed just before it are not taken as a choice. */
  openedAt: number;
}

/** A card that pops up while the user is typing must not take their Enter as an answer. */
const CARD_GRACE_MS = tokens.timing.questionCardGraceMs;
/** Nor may a permission panel: an Enter meant to send a message must not approve a command. */
const PERMISSION_GRACE_MS = tokens.timing.permissionGraceMs;

interface PickerState {
  optionId: string;
  /** The command that opened it, used for the transcript line. */
  command: "/model" | "/effort";
  index: number;
}

const PICKER_TEXT = {
  "/model": { title: "Select model", subtitle: "Switch the model for this session.", label: "model" },
  "/effort": {
    title: "Select reasoning effort",
    subtitle: "Choose how much the agent thinks before answering.",
    label: "effort",
  },
} as const;

/** Erases the screen and the scrollback, then homes the cursor. */
const CLEAR_SCREEN_AND_SCROLLBACK = "\x1b[2J\x1b[3J\x1b[H";

/** Enter with a modifier in xterm's modifyOtherKeys encoding (`CSI 27 ; modifier ; 13 ~`), its ESC removed. */
const MODIFIED_ENTER = /^\[27;\d+;13~$/u;
/** The rest of a control sequence the key parser left whole, its ESC removed. */
const UNPARSED_SEQUENCE = /^\[\??\d+(?:[;:]\d*)*[~A-Za-z]$/u;

/** How long a first Ctrl+C or Esc waits for the second press. */
const CONFIRM_WINDOW_MS = 2000;

interface HistoryState {
  /** Position in `history` while browsing it. */
  index: number;
  /** What was in the input before browsing started. */
  draft: HistoryEntry;
}

/** Ctrl+R: an incremental search through earlier input, newest first. */
interface SearchState {
  query: string;
  /** The entry shown and where the query starts in it, in code points. */
  match?: { index: number; start: number };
  /** The query matches nothing; the last match stays shown. */
  failed: boolean;
  /** The input as it was when the search started. */
  draft: { editor: EditorState; shell: boolean };
  /** Entries searched, oldest first: the history of every project. */
  pool: readonly HistoryEntry[];
}

interface SessionPickerState {
  sessions: readonly SessionSummary[];
  query: string;
  selected: number;
  /** Opened by `--resume` before any session: closing it quits. */
  startup: boolean;
}

/** The newest entry at or before `from` that contains `query`, skipping entries equal to `skip`. */
function findInHistory(pool: readonly HistoryEntry[], query: string, from: number, skip?: string) {
  const wanted = query.toLowerCase();
  if (!wanted) return undefined;
  for (let index = Math.min(from, pool.length - 1); index >= 0; index--) {
    const display = pool[index]?.display ?? "";
    if (display === skip) continue;
    const at = display.toLowerCase().indexOf(wanted);
    if (at >= 0) return { index, start: [...display.slice(0, at)].length };
  }
  return undefined;
}

function filterSessions(sessions: readonly SessionSummary[], query: string): SessionSummary[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [...sessions];
  return sessions.filter(
    (session) =>
      (session.title ?? "").toLowerCase().includes(wanted) || session.sessionId.toLowerCase().startsWith(wanted),
  );
}

type KeyInfo = Parameters<Parameters<typeof useInput>[0]>[1];

/** A panel or dialog in place of the input area, for a command ccish runs itself. */
type Panel =
  | { kind: "tasks"; state: TasksPanelState }
  | { kind: "diff"; state: DiffPanelState }
  | { kind: "add-dir-input"; command: string; editor: EditorState }
  | { kind: "add-dir-confirm"; command: string; path: string; selected: number }
  /** Before handing the terminal to the agent's own interface for a command only it has. */
  | { kind: "handoff"; text: string; selected: number };

function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/gu, (whole, key: string) => (key in values ? String(values[key]) : whole));
}

/** The `@` word being typed and the paths offered for it. */
interface MentionMenu {
  token: MentionToken;
  suggestions: string[];
  /** The word is a path, such as `../` or `~/`, and the suggestions are that directory's entries. */
  byPath: boolean;
}

/** The entries of the directory an `@` path names, as last read. */
interface DirectoryListing {
  directory: string;
  entries: readonly string[];
}

/** Sections of the live area, stacked top to bottom with an optional blank line above each. */
interface Section {
  text: string;
  gap: boolean;
}

function stack(sections: readonly Section[], width: number): string[] {
  const lines: string[] = [];
  for (const section of sections) {
    if (section.gap && lines.length > 0) lines.push("");
    // Every row must fit the terminal so the line count, and with it the cursor row, stays exact.
    for (const line of section.text.split("\n")) lines.push(...wrapStyled(line, width));
  }
  return lines;
}

/**
 * useState whose latest value is also kept in a ref, updated as soon as it is set. Key handlers read the
 * ref so that keys arriving before the next render see the effect of the keys before them.
 */
function useLatestState<T>(
  initial: T | (() => T),
): [T, (next: T | ((previous: T) => T)) => void, { readonly current: T }] {
  const [value, setValue] = useState(initial);
  const ref = useRef(value);
  const set = useCallback((next: T | ((previous: T) => T)) => {
    ref.current = typeof next === "function" ? (next as (previous: T) => T)(ref.current) : next;
    setValue(ref.current);
  }, []);
  return [value, set, ref];
}

const NO_SERVICES: AppServices = {};

export function App({
  controller,
  info,
  services = NO_SERVICES,
}: {
  controller: SessionController;
  info: AppInfo;
  services?: AppServices;
}) {
  const { transcript, queued, shellRunning, waiting } = useSyncExternalStore(controller.subscribe, controller.getState);
  const waitingSince = useRef(0);
  if (waiting && waitingSince.current === 0) waitingSince.current = Date.now();
  if (!waiting) waitingSince.current = 0;
  const { exit } = useApp();
  const { setCursorPosition } = useCursor();
  const { columns, rows } = useWindowSize();
  const width = Math.max(40, columns || 100);
  const height = Math.max(10, rows || 40);
  const [tick, setTick] = useState(0);
  const [editor, setEditor, editorRef] = useLatestState<EditorState>(EMPTY_EDITOR);
  const [history, setHistory, historyRef] = useLatestState<HistoryEntry[]>(() => services.history?.load() ?? []);
  const [search, setSearch, searchRef] = useLatestState<SearchState | undefined>(undefined);
  const [sessionPicker, setSessionPicker, sessionPickerRef] = useLatestState<SessionPickerState | undefined>(
    info.startupSessions?.length
      ? { sessions: info.startupSessions, query: "", selected: 0, startup: true }
      : undefined,
  );
  const [files, setFiles, filesRef] = useLatestState<readonly string[]>([]);
  const [listing, setListing, listingRef] = useLatestState<DirectoryListing | undefined>(undefined);
  const [panel, setPanel, panelRef] = useLatestState<Panel | undefined>(undefined);
  /** When each background task was first seen, for its running time. */
  const taskSeen = useRef(new Map<string, number>());
  /** The highlighted `@` suggestion; none until ↓ is pressed, except the first for a path. */
  const [mentionIndex, setMentionIndex, mentionIndexRef] = useLatestState(-1);
  /** The input value when Esc closed the `@` suggestions; they stay closed until it changes. */
  const [mentionDismissed, setMentionDismissed, mentionDismissedRef] = useLatestState<string | undefined>(undefined);
  const [browsing, setBrowsing, browsingRef] = useLatestState<HistoryState | undefined>(undefined);
  const [menuIndex, setMenuIndex, menuIndexRef] = useLatestState(0);
  const [permissionIndex, setPermissionIndex, permissionIndexRef] = useLatestState(0);
  const [exitArmedAt, setExitArmedAt, exitArmedRef] = useLatestState<number | undefined>(undefined);
  const [clearArmedAt, setClearArmedAt, clearArmedRef] = useLatestState<number | undefined>(undefined);
  const [, setKilled, killedRef] = useLatestState<string | undefined>(undefined);
  const [killHint, setKillHint] = useLatestState(false);
  const [pastes, setPastes, pastesRef] = useLatestState<PastedText[]>([]);
  const [picker, setPicker, pickerRef] = useLatestState<PickerState | undefined>(undefined);
  const [shellMode, setShellMode, shellModeRef] = useLatestState(false);
  /** Ctrl+X was pressed; a Ctrl+S right after sends the queued input now. */
  const [, setChordAt, chordRef] = useLatestState<number | undefined>(undefined);
  /** The card for questions the agent asked at the end of its turn, or that its running turn waits on. */
  const [card, setCard, cardRef] = useLatestState<QuestionCard | undefined>(undefined);
  const dismissedQuestions = useRef(new Set<string>());
  /** Numbers pasted text and images alike; it keeps counting across messages. */
  const pasteCounter = useRef(0);
  /** Images pasted this session, by placeholder. */
  const images = useRef(new Map<string, PromptImage>());
  const lastGeneration = useRef(transcript.generation);
  const lastWidth = useRef(width);
  const redraws = useRef(0);
  const staticCache = useRef(new Map<string, string>());
  const printed = useRef(new Map<string, { parts: TranscriptPart[]; final: boolean }>());

  const blocks = useMemo(() => toBlocks(transcript.items), [transcript.items]);
  const settled = settledCount(blocks, transcript);
  const tools = useMemo(
    () => new Map(transcript.items.flatMap((item) => (item.kind === "tool" ? [[item.id, item] as const] : []))),
    [transcript.items],
  );
  const animating =
    waiting ||
    transcript.turn.active ||
    blocks.some((block) => block.kind === "shell" && block.status === "running") ||
    blocks.slice(settled).some((block) => block.kind === "tool" && block.item.status !== "completed");

  useEffect(() => {
    if (!animating) return;
    const timer = setInterval(() => setTick((value) => value + 1), tokens.timing.spinnerFrameMs);
    return () => clearInterval(timer);
  }, [animating]);

  /** When each permission request first showed. */
  const permissionShown = useRef(new Map<string, number>());
  useEffect(() => {
    for (const item of transcript.items) {
      if (item.kind === "tool" && (item.background || item.summary?.agent) && !taskSeen.current.has(item.id)) {
        taskSeen.current.set(item.id, Date.now());
      }
    }
  }, [transcript.items]);

  useEffect(() => {
    if (!transcript.permission) return;
    setPermissionIndex(0);
    if (!permissionShown.current.has(transcript.permission.requestId)) {
      permissionShown.current.set(transcript.permission.requestId, Date.now());
    }
  }, [transcript.permission, setPermissionIndex]);

  useEffect(() => {
    if (exitArmedAt === undefined) return;
    const timer = setTimeout(() => setExitArmedAt(undefined), CONFIRM_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [exitArmedAt, setExitArmedAt]);

  useEffect(() => {
    if (clearArmedAt === undefined) return;
    const timer = setTimeout(() => setClearArmedAt(undefined), CONFIRM_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [clearArmedAt, setClearArmedAt]);

  // The running turn waits on questions, or the agent's last turn ended on a question nobody has answered yet.
  const pendingQuestion = useMemo(() => {
    const asking = transcript.asking;
    if (asking) {
      const tool = transcript.items.find((item) => item.kind === "tool" && item.id === asking.toolCallId);
      const questions = tool?.kind === "tool" ? tool.summary?.questions : undefined;
      return questions ? { id: asking.toolCallId, questions, requestId: asking.requestId } : undefined;
    }
    if (transcript.turn.active) return undefined;
    for (let i = transcript.items.length - 1; i >= 0; i--) {
      const item = transcript.items[i];
      if (!item || item.kind === "user") return undefined;
      // Questions answered or withdrawn within their turn are settled.
      if (item.kind === "tool" && item.summary?.questions && !item.summary.answers)
        return { id: item.id, questions: item.summary.questions };
    }
    return undefined;
  }, [transcript.items, transcript.turn.active, transcript.asking]);

  useEffect(() => {
    const open = cardRef.current;
    if (!pendingQuestion || dismissedQuestions.current.has(pendingQuestion.id)) {
      if (open) setCard(undefined);
      return;
    }
    if (open?.toolId === pendingQuestion.id) return;
    const { questions } = pendingQuestion;
    setCard({
      toolId: pendingQuestion.id,
      ...("requestId" in pendingQuestion ? { requestId: pendingQuestion.requestId } : {}),
      questions,
      index: 0,
      cursor: 0,
      ticked: questions.map(() => []),
      answered: questions.map(() => false),
      typed: questions.map(() => EMPTY_EDITOR),
      answers: [],
      openedAt: Date.now(),
    });
  }, [pendingQuestion, cardRef, setCard]);

  const context: RenderContext = { cwd: info.cwd, width, rows: height, agentName: info.agentName, tick };
  const busy = transcript.turn.active || shellRunning || waiting;
  const commandContext = (current: Transcript) => ({
    transcript: current,
    agentName: info.agentName,
    native: info.nativeCommands,
    canResume: info.canResume === true,
    canAddDirectory: info.canAddDirectory === true,
    canRename: services.renameSession !== undefined,
  });
  const filterCommands = (current: Transcript, query: string | undefined) => {
    if (query === undefined) return [];
    const all = menuCommands(commandContext(current));
    return all.filter((command) => command.name.toLowerCase().startsWith(query.toLowerCase()));
  };
  const mentionMenu = (
    state: EditorState,
    shell: boolean,
    searching: boolean,
    dismissed: string | undefined,
    paths: readonly string[],
    browsed: DirectoryListing | undefined,
  ): MentionMenu | undefined => {
    if (shell || searching || dismissed === state.value || commandQuery(state.value) !== undefined) return undefined;
    const token = mentionAt(state.value, state.cursor);
    if (!token) return undefined;
    const path = pathQuery(token.query);
    if (path && browsed?.directory !== path.directory) return undefined;
    const suggestions = path ? suggestEntries(browsed?.entries ?? [], path) : suggestPaths(paths, token.query);
    return suggestions.length > 0 ? { token, suggestions, byPath: path !== undefined } : undefined;
  };
  const query = shellMode || search ? undefined : commandQuery(editor.value);
  // biome-ignore lint/correctness/useExhaustiveDependencies: filterCommands only reads the listed values
  const commands = useMemo(
    () => filterCommands(transcript, query),
    [query, transcript, info.agentName, info.nativeCommands, info.canResume],
  );
  const menuOpen = query !== undefined && !transcript.permission && picker === undefined;
  const mentionToken = shellMode || search ? undefined : mentionAt(editor.value, editor.cursor);
  const typingMention = mentionToken !== undefined;
  const browsedDirectory = mentionToken ? pathQuery(mentionToken.query)?.directory : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: mentionMenu only reads the listed values
  const mention = useMemo(
    () => mentionMenu(editor, shellMode, search !== undefined, mentionDismissed, files, listing),
    [editor, shellMode, search, mentionDismissed, files, listing],
  );

  useEffect(() => {
    if (!typingMention || !services.listFiles) return;
    let current = true;
    void services.listFiles().then((paths) => {
      if (current) setFiles(paths);
    });
    return () => {
      current = false;
    };
  }, [typingMention, services, setFiles]);

  // A path such as `../` or `~/` is read afresh each time its directory is entered.
  useEffect(() => {
    if (browsedDirectory === undefined || !services.listDirectory) return;
    let current = true;
    void services.listDirectory(browsedDirectory).then((entries) => {
      if (current) setListing({ directory: browsedDirectory, entries });
    });
    return () => {
      current = false;
    };
  }, [browsedDirectory, services, setListing]);

  const modelOption = findModelOption(transcript);
  const modelName =
    modelOption?.values.find((value) => value.value === modelOption.currentValue)?.name ?? modelOption?.currentValue;
  const effort = findEffortOption(transcript);
  const effortName = effort?.values.find((value) => value.value === effort.currentValue)?.name ?? effort?.currentValue;
  const pickerOption = picker ? transcript.config.find((option) => option.id === picker.optionId) : undefined;
  const textWidth = inputTextWidth(width);

  /**
   * The state key handlers act on. Keys can arrive faster than the screen redraws, so handlers read the
   * latest values from refs and the controller rather than from the last render.
   */
  const latest = () => {
    const view = controller.getState();
    const current = view.transcript;
    const editorNow = editorRef.current;
    const shellNow = shellModeRef.current;
    const pickerNow = pickerRef.current;
    const searchNow = searchRef.current;
    const queryNow = shellNow || searchNow ? undefined : commandQuery(editorNow.value);
    return {
      transcript: current,
      queued: view.queued,
      busy: current.turn.active || view.shellRunning || view.waiting,
      editor: editorNow,
      shell: shellNow,
      picker: pickerNow,
      pickerOption: pickerNow ? current.config.find((option) => option.id === pickerNow.optionId) : undefined,
      commands: filterCommands(current, queryNow),
      menuOpen: queryNow !== undefined && !current.permission && pickerNow === undefined,
      search: searchNow,
      sessionPicker: sessionPickerRef.current,
      mention: mentionMenu(
        editorNow,
        shellNow,
        searchNow !== undefined,
        mentionDismissedRef.current,
        filesRef.current,
        listingRef.current,
      ),
    };
  };

  /** Applies an edit typed by the user; leaving history browsing and disarming the two-press keys. */
  const change = (next: EditorState | ((state: EditorState) => EditorState)) => {
    setEditor(next);
    setBrowsing(undefined);
    setClearArmedAt(undefined);
    setExitArmedAt(undefined);
    setMenuIndex(0);
    setMentionIndex(-1);
    setMentionDismissed(undefined);
  };

  const applyKill = (make: (state: EditorState) => Kill) => {
    const result = make(editorRef.current);
    if (!result.killed) return;
    change(result.state);
    setKilled(result.killed);
    setKillHint(true);
  };

  const resetInput = () => {
    setEditor(EMPTY_EDITOR);
    setShellMode(false);
    setBrowsing(undefined);
    setSearch(undefined);
    setPastes([]);
    setClearArmedAt(undefined);
    setMentionIndex(-1);
    setMentionDismissed(undefined);
  };

  /** The input as history keeps it: shell commands with their `!`, collapsed pastes with their text. */
  const historyEntry = (raw: string, shell: boolean): HistoryEntry => {
    const display = `${shell ? "!" : ""}${raw.trim()}`;
    const pastes = pastesRef.current
      .filter((paste) => raw.includes(paste.label))
      .map(({ id, label, text }) => ({ id, label, text }));
    return pastes.length > 0 ? { display, pastes } : { display };
  };

  const remember = (entry: HistoryEntry) => {
    if (!entry.display.trim()) return;
    setHistory((list) => (list.at(-1)?.display === entry.display ? list : [...list, entry]));
    services.history?.append(entry);
  };

  /** The message to send: images by the placeholders still in the text, files by their `@` mentions. */
  const promptFor = (text: string): PromptInput => {
    const attached = [...images.current.values()]
      .map((image) => ({ image, at: image.label ? text.indexOf(image.label) : -1 }))
      .filter((entry) => entry.at >= 0)
      .sort((a, b) => a.at - b.at)
      .map((entry) => entry.image);
    const mentions = services.resolveMentions?.(text) ?? [];
    return {
      text,
      ...(attached.length > 0 ? { images: attached } : {}),
      ...(mentions.length > 0 ? { mentions } : {}),
    };
  };

  // ---------------------------------------------------------------- questions

  const closeQuestions = (toolId: string) => {
    dismissedQuestions.current.add(toolId);
    setCard(undefined);
  };

  /** Puts the card away unanswered; questions the running turn waits on stop the turn, as Esc does. */
  const dismissCard = (state: QuestionCard) => {
    closeQuestions(state.toolId);
    if (state.requestId) controller.cancel();
  };

  /** Records the answer to the card's current question; after the last one the answers go to the agent. */
  const answerQuestion = (state: QuestionCard, answer: string) => {
    const question = state.questions[state.index];
    if (!question) return;
    const answers = [...state.answers, { question: question.question, answer }];
    const answered = state.answered.map((done, index) => done || index === state.index);
    if (state.index + 1 < state.questions.length) {
      setCard({ ...state, index: state.index + 1, cursor: 0, answers, answered });
      return;
    }
    closeQuestions(state.toolId);
    if (state.requestId) controller.answerQuestions(answers);
    else controller.submit(formatAnswers(answers));
  };

  const activateCardRow = (state: QuestionCard, rowIndex: number) => {
    const question = state.questions[state.index];
    const row = question ? cardRows(question)[rowIndex] : undefined;
    if (!question || !row) return;
    if (row.kind === "chat") {
      dismissCard(state);
      return;
    }
    if (row.kind === "type") {
      const typed = (state.typed?.[state.index] ?? EMPTY_EDITOR).value.trim();
      // A number key moves to the row; Enter on it answers with the typed text, or ticks it.
      if (state.cursor !== rowIndex || !typed) focusCardRow(state, rowIndex);
      else if (question.multiSelect) tickCardRow(state, question.options.length);
      else answerQuestion(state, typed);
      return;
    }
    if (row.kind === "submit") {
      const ticked = state.ticked[state.index] ?? [];
      const typed = (state.typed?.[state.index] ?? EMPTY_EDITOR).value.trim();
      const labels = ticked
        .map((index) => (index === question.options.length ? typed : (question.options[index]?.label ?? "")))
        .filter(Boolean);
      answerQuestion(state, labels.length > 0 ? labels.join(", ") : "(none)");
      return;
    }
    if (!question.multiSelect) {
      answerQuestion(state, question.options[row.index]?.label ?? "");
      return;
    }
    tickCardRow({ ...state, cursor: rowIndex }, row.index);
  };

  /** Ticks or unticks a row of a multi-select question: an option, or the typed answer. */
  const tickCardRow = (state: QuestionCard, tickIndex: number, tick?: boolean) => {
    const current = new Set(state.ticked[state.index] ?? []);
    if (tick ?? !current.has(tickIndex)) current.add(tickIndex);
    else current.delete(tickIndex);
    setCard({
      ...state,
      ticked: state.ticked.map((list, index) => (index === state.index ? [...current].sort((a, b) => a - b) : list)),
    });
  };

  /** Selects a row; arriving at the typed answer puts its cursor at the start, as in Claude Code. */
  const focusCardRow = (state: QuestionCard, rowIndex: number) => {
    const question = state.questions[state.index];
    const row = question ? cardRows(question)[rowIndex] : undefined;
    const typed = state.typed?.map((field, index) => (index === state.index ? toStart(field) : field));
    setCard({ ...state, cursor: rowIndex, ...(row?.kind === "type" && typed ? { typed } : {}) });
  };

  /** An edit in the `Type something` row; in a multi-select question, typing ticks it and clearing it unticks it. */
  const editCardAnswer = (state: QuestionCard, next: EditorState | undefined) => {
    const question = state.questions[state.index];
    const field = state.typed?.[state.index] ?? EMPTY_EDITOR;
    if (!question || !next) return;
    const typed = (state.typed ?? state.questions.map(() => EMPTY_EDITOR)).map((entry, index) =>
      index === state.index ? next : entry,
    );
    if (question.multiSelect && next.value !== field.value)
      tickCardRow({ ...state, typed }, question.options.length, next.value.trim() !== "");
    else setCard({ ...state, typed });
  };

  // ---------------------------------------------------------------- commands ccish runs itself

  /** Background commands and subagents of the session, for /tasks. */
  const taskViews = (current: Transcript): TaskView[] =>
    current.items.flatMap((item): TaskView[] => {
      if (item.kind !== "tool" || !(item.background || item.summary?.agent)) return [];
      const running = item.status === "pending" || item.status === "in_progress";
      const seen = taskSeen.current.get(item.id) ?? Date.now();
      const output = cleanOutput(
        item.content.flatMap((content) => (content.type === "text" ? [content.text] : [])).join("\n"),
      );
      const agent = item.summary?.agent;
      return [
        {
          id: item.id,
          title: agent?.name ?? item.title,
          kind: agent ? "agent" : "shell",
          status: running ? "running" : item.status === "failed" ? "failed" : "completed",
          ...(running ? { runtime: formatDuration(Date.now() - seen) } : {}),
          ...(agent ? {} : { command: item.title }),
          ...(output ? { output } : {}),
        },
      ];
    });

  /** /tasks opens on the list, or on the only running task's details. */
  const openTasks = () => {
    const running = taskViews(controller.getState().transcript).filter((task) => task.status === "running");
    setPanel({
      kind: "tasks",
      state: { selected: 0, earlierOpen: false, ...(running.length === 1 ? { detail: running[0]?.id } : {}) },
    });
  };

  const openDiff = async () => {
    const changes = (await services.gitChanges?.()) ?? { message: tokens.text.diffNone };
    setPanel({
      kind: "diff",
      state:
        "files" in changes
          ? { files: changes.files, selected: 0 }
          : { files: [], selected: 0, message: changes.message },
    });
  };

  const viewDiffFile = async (state: DiffPanelState) => {
    const file = state.files[state.selected];
    if (!file || !services.gitFileTexts) return;
    const texts = await services.gitFileTexts(file.path);
    const rows = diffViewRows(file.path, texts.oldText, texts.newText, width);
    setPanel({ kind: "diff", state: { ...state, view: { path: file.path, rows, scroll: 0 } } });
  };

  const copyReply = async (command: string) => {
    const reply = controller.lastReply();
    if (!reply) {
      controller.localCommand(command, tokens.text.copyNothing);
      return;
    }
    const result = (await services.copyText?.(reply)) ?? { copied: false };
    const lines = [
      ...(result.copied
        ? [fill(tokens.text.copyDone, { chars: [...reply].length, lines: reply.split("\n").length })]
        : []),
      ...(result.file ? [fill(tokens.text.copyFile, { path: result.file })] : []),
    ];
    controller.localCommand(command, lines.join("\n") || tokens.text.copyNothing, result.copied ? "info" : "error");
  };

  /** /add-dir with a path: says why it cannot be added, or asks to confirm. */
  const askToAddDirectory = (command: string, typed: string) => {
    const checked = services.checkDirectory?.(typed);
    if (!checked?.exists) {
      controller.localCommand(command, fill(tokens.text.addDirMissing, { path: typed }));
      return;
    }
    if (checked.covered) {
      controller.localCommand(command, fill(tokens.text.addDirAlready, { path: checked.path }));
      return;
    }
    setPanel({ kind: "add-dir-confirm", command, path: checked.path, selected: 0 });
  };

  const finishAddDirectory = async (command: string, path: string, add: boolean) => {
    setPanel(undefined);
    if (!add) {
      controller.localCommand(command, fill(tokens.text.addDirDeclined, { path }));
      return;
    }
    const error = await controller.addDirectory(path);
    if (error) controller.localCommand(command, error, "error");
    else controller.localCommand(command, fill(tokens.text.addDirAdded, { path }));
  };

  /** A command only the agent's own interface has: confirm before handing the terminal over. */
  const askToHandOff = (text: string) => {
    if (controller.busy || controller.getState().transcript.permission) {
      controller.requestHandoff(text);
      return;
    }
    setPanel({ kind: "handoff", text, selected: 0 });
  };

  const closePanel = () => setPanel(undefined);

  /** Keys while a panel or dialog is open; they never reach the input box. */
  const panelKey = (current: Panel, input: string, key: KeyInfo) => {
    const cancel = key.escape || (key.ctrl && input === "c");
    switch (current.kind) {
      case "tasks": {
        const { state } = current;
        if (state.detail) {
          if (cancel) closePanel();
          else if (key.leftArrow)
            setPanel({ kind: "tasks", state: { selected: state.selected, earlierOpen: state.earlierOpen } });
          return;
        }
        const rows = taskRows(taskViews(controller.getState().transcript), state.earlierOpen);
        const select = (selected: number) => setPanel({ kind: "tasks", state: { ...state, selected } });
        if (cancel) closePanel();
        else if (key.upArrow) select(Math.max(0, state.selected - 1));
        else if (key.downArrow || key.tab) select(Math.min(rows.length - 1, state.selected + 1));
        else if (key.return) {
          const row = rows[state.selected];
          if (row?.earlier) setPanel({ kind: "tasks", state: { ...state, earlierOpen: !state.earlierOpen } });
          else if (row?.task) setPanel({ kind: "tasks", state: { ...state, detail: row.task.id } });
        }
        return;
      }
      case "diff": {
        const { state } = current;
        if (state.view) {
          const view = state.view;
          const last = Math.max(0, view.rows.length - diffViewRoom(height - 2));
          const scroll = (to: number) =>
            setPanel({ kind: "diff", state: { ...state, view: { ...view, scroll: Math.min(last, Math.max(0, to)) } } });
          if (key.ctrl && input === "c") closePanel();
          else if (key.escape || key.leftArrow)
            setPanel({ kind: "diff", state: { files: state.files, selected: state.selected } });
          else if (key.upArrow) scroll(view.scroll - 1);
          else if (key.downArrow) scroll(view.scroll + 1);
          else if (key.pageUp) scroll(view.scroll - diffViewRoom(height - 2));
          else if (key.pageDown || input === " ") scroll(view.scroll + diffViewRoom(height - 2));
          return;
        }
        const select = (selected: number) => setPanel({ kind: "diff", state: { ...state, selected } });
        if (cancel) closePanel();
        else if (key.upArrow) select(Math.max(0, state.selected - 1));
        else if (key.downArrow || key.tab) select(Math.min(Math.max(0, state.files.length - 1), state.selected + 1));
        else if (key.return) void viewDiffFile(state);
        return;
      }
      case "add-dir-input": {
        if (cancel) {
          closePanel();
          controller.localCommand(current.command, tokens.text.addDirCancelled);
          return;
        }
        if (key.return) {
          const typed = current.editor.value.trim();
          closePanel();
          if (typed) askToAddDirectory(current.command, typed);
          else controller.localCommand(current.command, tokens.text.addDirCancelled);
          return;
        }
        const editor = current.editor;
        let next: EditorState | undefined;
        if (key.leftArrow) next = moveCursor(editor, -1);
        else if (key.rightArrow) next = moveCursor(editor, 1);
        else if (key.home || (key.ctrl && input === "a")) next = lineStart(editor);
        else if (key.end || (key.ctrl && input === "e")) next = lineEnd(editor);
        else if (key.backspace || (key.ctrl && input === "h")) next = backspace(editor);
        else if (key.delete) next = deleteForward(editor);
        else if (key.ctrl && input === "u") next = killToLineStart(editor).state;
        else if (input && !key.ctrl && !key.meta) next = insert(editor, input.replace(/\n/gu, ""));
        if (next) setPanel({ ...current, editor: next });
        return;
      }
      case "add-dir-confirm": {
        const choose = (add: boolean) => void finishAddDirectory(current.command, current.path, add);
        if (cancel) choose(false);
        else if (key.upArrow || key.downArrow || key.tab) setPanel({ ...current, selected: 1 - current.selected });
        else if (key.return) choose(current.selected === 0);
        else if (input === "1" || input === "2") choose(input === "1");
        return;
      }
      case "handoff": {
        const choose = (open: boolean) => {
          closePanel();
          if (open && controller.requestHandoff(current.text)) exit();
        };
        if (cancel) choose(false);
        else if (key.upArrow || key.downArrow || key.tab) setPanel({ ...current, selected: 1 - current.selected });
        else if (key.return) choose(current.selected === 0);
        else if (input === "1" || input === "2") choose(input === "1");
        return;
      }
    }
  };

  const openResume = async (sessionId: string | undefined, command: string) => {
    if (sessionId) {
      await controller.resumeSession(sessionId, command);
      return;
    }
    if (controller.busy) {
      controller.localCommand(command, "Wait for the current turn to finish, or press Esc to stop it.", "error");
      return;
    }
    const sessions = await controller.listSessions();
    if (sessions.length === 0) {
      controller.localCommand(command, "No saved sessions for this directory.");
      return;
    }
    setSessionPicker({ sessions, query: "", selected: 0, startup: false });
  };

  const chooseSession = (state: SessionPickerState, session: SessionSummary | undefined) => {
    setSessionPicker(undefined);
    if (!session) {
      if (state.startup) exit();
      return;
    }
    void controller
      .resumeSession(session.sessionId, state.startup ? undefined : "/resume")
      .then(() => (state.startup ? services.afterStartupResume?.() : undefined));
  };

  const submit = (text: string) => {
    const message = expandPastes(text, pastesRef.current).trim();
    if (!message) return;
    const shell = shellModeRef.current;
    const entry = historyEntry(text, shell);
    if (shell) {
      remember(entry);
      resetInput();
      setKillHint(false);
      controller.runShell(message);
      return;
    }
    const current = controller.getState().transcript;
    const currentModel = findModelOption(current);
    const action = resolveInput(message, commandContext(current));
    if (action.kind === "exit") {
      exit();
      return;
    }
    remember(entry);
    resetInput();
    setKillHint(false);
    switch (action.kind) {
      case "picker": {
        const option = current.config.find((o) => o.id === action.optionId);
        const index = option?.values.findIndex((value) => value.value === option.currentValue) ?? -1;
        const command = option?.id === currentModel?.id ? "/model" : "/effort";
        setPicker({ optionId: action.optionId, command, index: Math.max(0, index) });
        const readNotes = services.readOptionNotes;
        if (readNotes) void controller.refreshOptionNotes(action.optionId, (category) => readNotes(category));
        return;
      }
      case "set_option": {
        const label = action.optionId === currentModel?.id ? "model" : "effort";
        void controller.setOption(action.command, action.optionId, action.value, action.name, label);
        return;
      }
      case "clear":
        void controller.clearSession(message);
        return;
      case "resume":
        void openResume(action.sessionId, message);
        return;
      case "copy":
        void copyReply(message);
        return;
      case "tasks":
        openTasks();
        return;
      case "diff":
        void openDiff();
        return;
      case "add_dir":
        if (action.path === undefined) setPanel({ kind: "add-dir-input", command: message, editor: EMPTY_EDITOR });
        else askToAddDirectory(message, action.path);
        return;
      case "rename": {
        // Without a name, as Claude Code names the session from the conversation, the agent's own title does.
        const name = action.name ?? current.title;
        if (!services.renameSession) return;
        if (!name) controller.localCommand(message, tokens.text.renameUsage, "error");
        else
          void controller.renameSession(
            message,
            name,
            services.renameSession,
            tokens.text.renameFailed.replace("{agent}", info.agentName),
          );
        return;
      }
      case "context":
        controller.localCommand(message, contextReport(current));
        return;
      case "help":
        controller.localCommand(message, helpReport(commandContext(current)));
        return;
      case "native":
        if (action.print && services.runPrinted) {
          const run = services.runPrinted;
          void controller.runPrinted(action.text, run).then((done) => {
            if (!done) askToHandOff(action.text);
          });
          return;
        }
        askToHandOff(action.text);
        return;
      case "local_error":
        controller.localCommand(action.command, action.message, "error");
        return;
      case "agent_command":
        controller.submit(promptFor(action.text), { command: true });
        return;
      case "prompt":
        controller.submit(promptFor(action.text));
    }
  };

  const choosePicker = (index: number | undefined) => {
    const { picker: open, pickerOption: option } = latest();
    if (!open) return;
    setPicker(undefined);
    const text = PICKER_TEXT[open.command];
    const value = index === undefined ? undefined : option?.values[index];
    const currentName = option?.values.find((v) => v.value === option.currentValue)?.name;
    if (value) void controller.setOption(open.command, open.optionId, value.value, value.name, text.label);
    else controller.localCommand(open.command, `Kept ${text.label} ${currentName ?? ""}`.trim());
  };

  const answerPermission = (index: number | undefined) => {
    const options = controller.getState().transcript.permission?.options ?? [];
    if (index === undefined) {
      const reject = options.find((option) => option.kind === "reject_once" || option.kind === "reject_always");
      controller.answerPermission(reject?.id);
      return;
    }
    controller.answerPermission(options[index]?.id);
  };

  /** Puts a history entry in the input; shell commands are stored with their `!`. */
  const recall = (entry: HistoryEntry, cursor?: number) => {
    const shell = entry.display.startsWith("!");
    const value = shell ? entry.display.slice(1) : entry.display;
    setShellMode(shell);
    setEditor(cursor === undefined ? fromText(value) : { value, cursor: Math.max(0, cursor - (shell ? 1 : 0)) });
    const pastes = entry.pastes ?? [];
    setPastes(pastes);
    pasteCounter.current = Math.max(pasteCounter.current, ...pastes.map((paste) => paste.id));
  };

  const browseHistory = (delta: -1 | 1) => {
    const list = historyRef.current;
    const at = browsingRef.current;
    if (delta === -1) {
      if (list.length === 0) return;
      const index = at === undefined ? list.length - 1 : Math.max(0, at.index - 1);
      const draft = at?.draft ?? {
        display: `${shellModeRef.current ? "!" : ""}${editorRef.current.value}`,
        pastes: pastesRef.current,
      };
      setBrowsing({ index, draft });
      recall(list[index] ?? { display: "" });
      return;
    }
    if (at === undefined) return;
    const index = at.index + 1;
    if (index >= list.length) {
      setBrowsing(undefined);
      recall(at.draft);
    } else {
      setBrowsing({ ...at, index });
      recall(list[index] ?? { display: "" });
    }
  };

  // ---------------------------------------------------------------- history search

  const startSearch = () => {
    const pool = services.history?.loadAll?.() ?? historyRef.current;
    setBrowsing(undefined);
    setSearch({ query: "", failed: false, draft: { editor: editorRef.current, shell: shellModeRef.current }, pool });
  };

  /** Searches again for `query`, from the newest entry or, with `older`, from before the current match. */
  const searchFor = (state: SearchState, query: string, older = false) => {
    const from = older && state.match ? state.match.index - 1 : (state.match?.index ?? state.pool.length - 1);
    const shown = state.match ? state.pool[state.match.index]?.display : undefined;
    const found = query
      ? older
        ? findInHistory(state.pool, query, from, shown)
        : (findInHistory(state.pool, query, from) ?? findInHistory(state.pool, query, state.pool.length - 1))
      : undefined;
    if (found) setSearch({ ...state, query, match: found, failed: false });
    else if (!query) setSearch({ ...state, query, failed: false });
    else setSearch({ ...state, query, failed: true });
  };

  /** Leaves the search with the shown entry in the input, the cursor where the match starts. */
  const acceptSearch = (state: SearchState) => {
    setSearch(undefined);
    const entry = state.match ? state.pool[state.match.index] : undefined;
    if (entry) recall(entry, state.match?.start);
  };

  const cancelSearch = (state: SearchState) => {
    setSearch(undefined);
    setShellMode(state.draft.shell);
    setEditor(state.draft.editor);
  };

  // ---------------------------------------------------------------- pasting

  const addImage = (image: PromptImage) => {
    pasteCounter.current += 1;
    const label = tokens.input.imagePlaceholder.replace("{n}", String(pasteCounter.current));
    images.current.set(label, { ...image, label });
    change((state) => insert(state, label));
  };

  const pasteText = (raw: string) => {
    const text = normalizePaste(raw);
    if (!text) return;
    const searching = searchRef.current;
    if (searching) {
      searchFor(searching, searching.query + text.replace(/\n/gu, " "));
      return;
    }
    const image = info.acceptsImages ? services.imageFromPaste?.(text) : undefined;
    if (image) {
      addImage(image);
      return;
    }
    const value = editorRef.current.value;
    const existing = pastesRef.current.find((paste) => paste.text === text && value.includes(paste.label));
    if (existing) {
      // Pasting the same text again shows it in full.
      change((state) => {
        const at = state.value.indexOf(existing.label);
        const before = [...state.value.slice(0, at)].length;
        const expanded = state.value.replace(existing.label, existing.text);
        const grown = [...existing.text].length - [...existing.label].length;
        return { value: expanded, cursor: state.cursor > before ? state.cursor + grown : state.cursor };
      });
      setPastes((list) => list.filter((paste) => paste !== existing));
      return;
    }
    if (shouldCollapse(text)) {
      pasteCounter.current += 1;
      const label = pasteLabel(pasteCounter.current, text);
      setPastes((list) => [...list, { id: pasteCounter.current, text, label }]);
      change((state) => insert(state, label));
      return;
    }
    change((state) => insert(state, text));
  };

  /** Reads an image from the clipboard when the agent accepts images (used for empty Cmd+V pastes). */
  const pasteClipboardImage = async () => {
    if (!info.acceptsImages || searchRef.current) return;
    const image = await services.readClipboardImage?.();
    if (image) addImage(image);
  };

  /** Ctrl+V / Cmd+V: the clipboard's image when it holds one, its text otherwise. */
  const pasteClipboard = async () => {
    const image = info.acceptsImages ? await services.readClipboardImage?.() : undefined;
    if (image) {
      addImage(image);
      return;
    }
    const text = await services.readClipboardText?.();
    if (text) pasteText(text);
  };

  const acceptSuggestion = (menu: MentionMenu) => {
    const path = menu.suggestions[Math.min(Math.max(0, mentionIndexRef.current), menu.suggestions.length - 1)];
    // A directory taken from a path listing is opened: no space follows, and its entries are listed next.
    if (path) change(acceptMention(editorRef.current.value, menu.token, path, !(menu.byPath && path.endsWith("/"))));
  };

  const inputActive = !transcript.permission && picker === undefined && sessionPicker === undefined;

  usePaste(
    (raw) => {
      services.onActivity?.();
      const now = latest();
      const open = cardRef.current;
      if (open && !now.transcript.permission && (!now.busy || open.requestId)) {
        const question = open.questions[open.index];
        if (question && cardRows(question)[open.cursor]?.kind === "type")
          editCardAnswer(open, editField(open.typed?.[open.index] ?? EMPTY_EDITOR, raw, {}));
        return;
      }
      const current = panelRef.current;
      if (current?.kind === "add-dir-input") {
        setPanel({ ...current, editor: insert(current.editor, normalizePaste(raw).replace(/\n/gu, "")) });
        return;
      }
      if (current) return;
      // Terminals such as Warp emit an empty bracketed paste (`\x1b[200~\x1b[201~`) on Cmd+V
      // when the clipboard holds an image with no plain text.
      if (!raw) {
        void pasteClipboardImage();
        return;
      }
      pasteText(raw);
    },
    { isActive: inputActive },
  );

  useInput((input, key) => {
    services.onActivity?.();
    const now = latest();
    const permission = now.transcript.permission;
    const open = cardRef.current;
    if (open && !permission && (!now.busy || open.requestId)) {
      const question = open.questions[open.index];
      const rows = question ? cardRows(question) : [];
      const move = (delta: number) =>
        focusCardRow(open, rows.length > 0 ? (open.cursor + delta + rows.length) % rows.length : 0);
      const settled = Date.now() - open.openedAt >= CARD_GRACE_MS;
      // The `Type something` row is a one-line field: what is typed there, digits included, is the answer.
      const typing = rows[open.cursor]?.kind === "type";
      if (key.escape || (key.ctrl && input === "c")) dismissCard(open);
      else if (!settled && (key.return || /^[1-9]$/u.test(input))) return;
      else if (key.upArrow) move(-1);
      else if (key.downArrow) move(1);
      else if (key.tab && question?.multiSelect)
        setCard({ ...open, cursor: rows.findIndex((row) => row.kind === "submit") });
      else if (key.return) activateCardRow(open, open.cursor);
      else if (typing) {
        if (!key.tab && !UNPARSED_SEQUENCE.test(input))
          editCardAnswer(open, editField(open.typed?.[open.index] ?? EMPTY_EDITOR, input, key));
      } else if (/^[1-9]$/u.test(input)) {
        // Digits follow the numbers on screen, which skip the Submit row.
        const target = rows.map((row, index) => ({ row, index })).filter(({ row }) => row.kind !== "submit")[
          Number(input) - 1
        ];
        if (target) activateCardRow(open, target.index);
      }
      return;
    }
    const shownPanel = panelRef.current;
    if (shownPanel && !permission) {
      panelKey(shownPanel, input, key);
      return;
    }
    const choosing = now.sessionPicker;
    if (choosing) {
      const entries = filterSessions(choosing.sessions, choosing.query);
      const move = (delta: number) =>
        setSessionPicker({
          ...choosing,
          selected: entries.length > 0 ? (choosing.selected + delta + entries.length) % entries.length : 0,
        });
      if (key.ctrl && input === "c") chooseSession(choosing, undefined);
      else if (key.escape) {
        if (choosing.query) setSessionPicker({ ...choosing, query: "", selected: 0 });
        else chooseSession(choosing, undefined);
      } else if (key.upArrow) move(-1);
      else if (key.downArrow || key.tab) move(1);
      else if (key.return) {
        const chosen = entries[choosing.selected];
        if (chosen) chooseSession(choosing, chosen);
      } else if (key.backspace || key.delete)
        setSessionPicker({ ...choosing, query: [...choosing.query].slice(0, -1).join(""), selected: 0 });
      else if (input && !key.ctrl && !key.meta)
        setSessionPicker({ ...choosing, query: choosing.query + input, selected: 0 });
      return;
    }
    const searching = now.search;
    if (searching && !permission && now.picker === undefined) {
      if (key.ctrl && input === "r") searchFor(searching, searching.query, true);
      else if (key.ctrl && input === "c") cancelSearch(searching);
      else if (key.escape || key.tab) acceptSearch(searching);
      else if (key.return) {
        acceptSearch(searching);
        submit(editorRef.current.value);
      } else if (key.backspace || key.delete) searchFor(searching, [...searching.query].slice(0, -1).join(""));
      else if (input && !key.ctrl && !key.meta && !key.upArrow && !key.downArrow)
        searchFor(searching, searching.query + input);
      return;
    }
    if (key.ctrl && input === "c") {
      if (now.busy) {
        controller.cancel();
        return;
      }
      if (now.picker !== undefined) {
        choosePicker(undefined);
        return;
      }
      if (now.editor.value) {
        resetInput();
        setExitArmedAt(Date.now());
        return;
      }
      if (exitArmedRef.current !== undefined) exit();
      else setExitArmedAt(Date.now());
      return;
    }
    if (now.picker !== undefined) {
      const count = now.pickerOption?.values.length ?? 0;
      const move = (delta: number) =>
        setPicker((state) => (state && count > 0 ? { ...state, index: (state.index + delta + count) % count } : state));
      if (key.escape) choosePicker(undefined);
      else if (key.upArrow) move(-1);
      else if (key.downArrow || key.tab) move(1);
      else if (key.return) choosePicker(now.picker.index);
      else if (/^[1-9]$/u.test(input) && Number(input) <= count) choosePicker(Number(input) - 1);
      return;
    }
    if (permission) {
      const count = permission.options.length;
      const shown = permissionShown.current.get(permission.requestId);
      if (shown === undefined) permissionShown.current.set(permission.requestId, Date.now());
      const settled = shown !== undefined && Date.now() - shown >= PERMISSION_GRACE_MS;
      // Keys typed for the input box just before the panel appeared are not answers.
      if (!settled && (key.return || /^[1-9]$/u.test(input))) return;
      if (key.escape) answerPermission(undefined);
      else if (key.upArrow) setPermissionIndex((i) => (i - 1 + count) % count);
      else if (key.downArrow || key.tab) setPermissionIndex((i) => (i + 1) % count);
      else if (key.return) answerPermission(permissionIndexRef.current);
      else if (/^[1-9]$/u.test(input) && Number(input) <= count) answerPermission(Number(input) - 1);
      return;
    }
    const menu = now.mention;
    if (menu && !now.menuOpen) {
      const count = menu.suggestions.length;
      // A path listing starts on its first row and wraps around at either end.
      if (key.downArrow) {
        setMentionIndex((index) => (menu.byPath ? (Math.max(0, index) + 1) % count : Math.min(count - 1, index + 1)));
        return;
      }
      if (key.upArrow) {
        setMentionIndex((index) => (menu.byPath ? (Math.max(0, index) - 1 + count) % count : Math.max(0, index - 1)));
        return;
      }
      if (key.tab && !key.shift) {
        acceptSuggestion(menu);
        return;
      }
      if (key.escape) {
        setMentionDismissed(now.editor.value);
        return;
      }
      // Enter takes the suggestion, unless the word already is the first one: then it sends.
      if (key.return && !key.meta && !key.shift && !continuesLine(now.editor)) {
        if (mentionIndexRef.current >= 0 || menu.suggestions[0] !== menu.token.query) {
          acceptSuggestion(menu);
          return;
        }
      }
    }
    if (key.ctrl && input === "r") {
      startSearch();
      return;
    }
    if ((key.ctrl || key.super) && input.toLowerCase() === "v") {
      void pasteClipboard();
      return;
    }
    if (key.escape) {
      // Two Esc presses can arrive together as one Alt+Esc sequence.
      const twice = key.meta;
      if (now.busy) controller.cancel();
      else if (now.shell && !now.editor.value) setShellMode(false);
      else if (now.menuOpen) resetInput();
      else if (now.editor.value) {
        if (twice || clearArmedRef.current !== undefined) resetInput();
        else setClearArmedAt(Date.now());
      }
      return;
    }
    if (key.tab && key.shift) {
      void controller.cycleMode();
      return;
    }
    if (key.ctrl && input === "o") {
      controller.expandLatest();
      return;
    }
    if (key.ctrl && input === "x") {
      setChordAt(Date.now());
      return;
    }
    if (key.ctrl && input === "s") {
      // Ctrl+X Ctrl+S: stop the running turn so the queued input goes out now.
      const chord = chordRef.current;
      if (chord !== undefined && Date.now() - chord < CONFIRM_WINDOW_MS && now.queued.length > 0) controller.cancel();
      setChordAt(undefined);
      return;
    }
    // Alt+Enter, Shift+Enter and Ctrl+J start a new line. Under the kitty keyboard protocol Ctrl+J arrives as
    // Ctrl and `j` rather than a line feed, and Alt+Ctrl+J (ESC + line feed) as both modifiers and `j`.
    const newline =
      (key.return && (key.meta || key.shift)) || (key.ctrl && input === "j") || MODIFIED_ENTER.test(input);
    if (newline) {
      change((state) => insert(state, "\n"));
      return;
    }
    if (key.return) {
      const continued = continuesLine(now.editor);
      if (continued) {
        change(continued);
        return;
      }
      const chosen = now.commands[Math.min(menuIndexRef.current, Math.max(now.commands.length - 1, 0))];
      if (now.menuOpen && chosen && now.editor.value !== `/${chosen.name}`) {
        submit(`/${chosen.name}`);
        return;
      }
      submit(now.editor.value);
      return;
    }
    if (key.tab) {
      const command = now.commands[Math.min(menuIndexRef.current, Math.max(now.commands.length - 1, 0))];
      if (now.menuOpen && command) change(fromText(`/${command.name} `));
      return;
    }
    if (key.upArrow || key.downArrow) {
      const delta = key.upArrow ? -1 : 1;
      if (now.menuOpen) {
        setMenuIndex((i) => Math.min(Math.max(now.commands.length - 1, 0), Math.max(0, i + delta)));
        return;
      }
      if (delta === -1 && now.queued.length > 0 && now.editor.value === "") {
        // Up pulls queued input back into the box for editing.
        const taken = controller.takeQueued();
        setShellMode(taken.every((entry) => entry.kind === "shell"));
        change(fromText(taken.map((entry) => entry.text).join("\n")));
        return;
      }
      const moved = moveVertical(now.editor, textWidth, delta);
      if (moved) setEditor(moved);
      else browseHistory(delta);
      return;
    }
    const wordMove = key.meta || key.ctrl;
    if (key.leftArrow) return setEditor((state) => (wordMove ? wordLeft(state) : moveCursor(state, -1)));
    if (key.rightArrow) return setEditor((state) => (wordMove ? wordRight(state) : moveCursor(state, 1)));
    if (key.home || (key.ctrl && input === "a")) return setEditor((state) => lineStart(state));
    if (key.end || (key.ctrl && input === "e")) return setEditor((state) => lineEnd(state));
    if (key.meta && input === "b") return setEditor((state) => wordLeft(state));
    if (key.meta && input === "f") return setEditor((state) => wordRight(state));
    if (key.ctrl && input === "b") return setEditor((state) => moveCursor(state, -1));
    if (key.ctrl && input === "f") return setEditor((state) => moveCursor(state, 1));
    if (key.backspace && key.meta) return applyKill(deleteWordLeft);
    if (key.backspace || (key.ctrl && input === "h")) {
      // Backspace at the start of the input leaves shell mode and keeps the text.
      if (now.shell && now.editor.cursor === 0) return setShellMode(false);
      const labels = [...images.current.keys(), ...pastesRef.current.map((paste) => paste.label)];
      const whole = backspacePlaceholder(now.editor, labels);
      return change(whole ?? ((state) => backspace(state)));
    }
    if (key.delete || (key.ctrl && input === "d")) return change((state) => deleteForward(state));
    if (key.ctrl && input === "w") return applyKill(deleteWordBefore);
    if (key.ctrl && input === "k") return applyKill(killToLineEnd);
    if (key.ctrl && input === "u") return applyKill(killToLineStart);
    if (key.ctrl && input === "y") {
      const text = killedRef.current;
      if (text) change((state) => insert(state, text));
      return;
    }
    // A key sequence the parser did not recognise is not text to insert.
    if (key.ctrl || key.meta || key.super || !input || UNPARSED_SEQUENCE.test(input)) return;
    setKillHint(false);
    if (!now.shell && now.editor.value === "" && input.startsWith("!")) {
      setShellMode(true);
      change((state) => insert(state, input.slice(1)));
      return;
    }
    change((state) => insert(state, input));
  });

  // ---------------------------------------------------------------- transcript above the live area

  // A narrower terminal re-wraps what it already shows, so the old rows no longer line up. Like Claude
  // Code, clear the screen and scrollback and print the whole transcript again at the new width. This
  // runs while rendering so the clear reaches the terminal before Ink writes the new frame.
  // Another session taking over the screen starts it over the same way.
  if (width < lastWidth.current || transcript.generation !== lastGeneration.current) {
    redraws.current += 1;
    staticCache.current.clear();
    printed.current.clear();
    process.stdout.write(CLEAR_SCREEN_AND_SCROLLBACK);
  }
  lastWidth.current = width;
  lastGeneration.current = transcript.generation;

  // Like Claude Code's "Opus 5.5 with xhigh effort · Claude Ultra".
  const headerSubtitle = [
    modelName ? `${modelName}${effortName ? ` with ${effortName.toLowerCase()} effort` : ""}` : undefined,
    transcript.subscription,
  ]
    .filter(Boolean)
    .join(" · ");
  const header: TranscriptPart = {
    key: "header",
    text: renderHeader({
      agent: info.agentName,
      version: info.agentDetail,
      ...(headerSubtitle ? { subtitle: headerSubtitle } : {}),
      cwd: info.displayCwd,
      ...(info.logo ? { logo: info.logo } : {}),
      width,
    }),
    gap: false,
  };
  const cached = (key: string, render: () => string) => {
    let text = staticCache.current.get(key);
    if (text === undefined) {
      text = render();
      staticCache.current.set(key, text);
    }
    return text;
  };
  /**
   * Parts of an assistant message already handed to <Static>. The list only grows: <Static> prints
   * items by position, so a part, once printed, keeps its place even if later text re-splits the message.
   */
  const printedParts = (block: Extract<Block, { kind: "assistant" }>, final: boolean) => {
    const known = printed.current.get(block.key);
    if (known?.final) return { parts: known.parts, tail: [] as TranscriptPart[] };
    const parts = assistantParts(block.key, block.text, width);
    const ready = final ? parts : parts.slice(0, -1);
    const kept = known?.parts ?? [];
    const merged = ready.length > kept.length ? [...kept, ...ready.slice(kept.length)] : kept;
    printed.current.set(block.key, { parts: merged, final });
    return { parts: merged, tail: final ? [] : parts.slice(merged.length) };
  };
  const settledParts = (block: Block): TranscriptPart[] => {
    if (block.kind === "assistant") return printedParts(block, true).parts;
    return [{ key: block.key, text: cached(block.key, () => renderBlock(block, context)), gap: true }];
  };
  const staticEntries: TranscriptPart[] = [header, ...blocks.slice(0, settled).flatMap(settledParts)];

  // A streaming message prints its finished Markdown blocks right away; only the last one stays live.
  let live: Block[] = blocks.slice(settled);
  let streamingTail: TranscriptPart[] = [];
  const first = live[0];
  if (first?.kind === "assistant") {
    const { parts, tail } = printedParts(first, false);
    staticEntries.push(...parts);
    streamingTail = tail;
    live = live.slice(1);
  }

  // ---------------------------------------------------------------- live area

  const permission = transcript.permission;
  const permissionTool: ToolItem | undefined = permission?.toolCallId ? tools.get(permission.toolCallId) : undefined;
  const sections: Section[] = [];
  if (streamingTail.length > 0) sections.push({ text: joinParts(streamingTail), gap: true });
  for (const block of live) sections.push({ text: renderBlock(block, context, permission?.toolCallId), gap: true });
  if (queued.length > 0) sections.push({ text: renderQueued(queued, width), gap: true });
  if (waiting) {
    sections.push({
      text: renderWorking(
        { seed: "waiting", elapsedMs: Date.now() - waitingSince.current, outputChars: 0, thinking: false },
        tick,
      ),
      gap: true,
    });
  } else if (transcript.turn.active && !permission && !transcript.asking) {
    // The turn waits for the user on a permission panel or a question card, as in Claude Code.
    const working = renderWorking(
      {
        seed: transcript.items.findLast((item) => item.kind === "user")?.id ?? "turn",
        elapsedMs: Date.now() - (transcript.turn.startedAt ?? Date.now()),
        outputChars: transcript.turn.outputChars,
        thinking: transcript.turn.thinking,
      },
      tick,
    );
    const plan = transcript.plan && transcript.plan.length > 0 ? `\n${renderPlan(transcript.plan)}` : "";
    sections.push({ text: `${working}${plan}`, gap: true });
  }

  const modeStyle = transcript.modes ? modeStyleFor(transcript.modes.current, info.modeStyles) : undefined;
  const background = runningInBackground(transcript).length;
  const hasPaste = pastes.some((paste) => editor.value.includes(paste.label));
  // While something runs the mode line keeps `esc to interrupt`; the paste hint moves to the right.
  const pasteHint = hasPaste ? "paste again to expand" : undefined;
  const footerMessage = exitArmedAt
    ? "Press Ctrl-C again to exit"
    : transcript.exited
      ? `${info.agentName} has exited · press Ctrl-C twice to quit`
      : busy
        ? undefined
        : pasteHint;
  const footerHint = clearArmedAt
    ? "esc again to clear"
    : killHint
      ? "ctrl+y to paste deleted text"
      : busy
        ? pasteHint
        : undefined;

  let cursorRow: number | undefined;
  let cursorCol = 0;
  if (panel && panel.kind !== "diff" && !permission) {
    if (panel.kind === "tasks") {
      sections.push({ text: renderTasksPanel(taskViews(transcript), panel.state, width, height - 2), gap: true });
    } else if (panel.kind === "add-dir-input") {
      const before = [...panel.editor.value].slice(0, panel.editor.cursor).join("");
      const view = renderAddDirInput(info.agentName, panel.editor.value, visibleWidth(before), width);
      const above = stack(sections, width);
      cursorRow = above.length + (above.length > 0 ? 1 : 0) + view.cursor.row;
      cursorCol = view.cursor.col;
      sections.push({ text: view.text, gap: true });
    } else if (panel.kind === "add-dir-confirm") {
      sections.push({ text: renderAddDirConfirm(info.agentName, panel.path, panel.selected, width), gap: true });
    } else {
      sections.push({
        text: renderHandoffConfirm(info.agentName, panel.text, panel.selected, width, !info.nativeUntyped),
        gap: true,
      });
    }
  } else if (sessionPicker) {
    const entries = filterSessions(sessionPicker.sessions, sessionPicker.query).map((session) => ({
      // A title is plain text: Markdown links in it (such as file references) show as their text.
      title: session.title?.replace(/\[([^\]\n]*)\]\([^)\s]*\)/gu, "$1").trim() || session.sessionId,
      detail: [
        session.updatedAt && !Number.isNaN(Date.parse(session.updatedAt))
          ? formatAge(Date.parse(session.updatedAt), Date.now())
          : undefined,
        session.sessionId.slice(0, 8),
      ]
        .filter(Boolean)
        .join(" · "),
    }));
    const view = renderSessionPicker(
      {
        entries,
        total: sessionPicker.sessions.length,
        query: sessionPicker.query,
        selected: Math.min(sessionPicker.selected, Math.max(0, entries.length - 1)),
        project: basename(info.cwd),
      },
      width,
      height - 2,
    );
    if (view.cursor) {
      const before = stack(sections, width);
      cursorRow = before.length + (before.length > 0 ? 1 : 0) + view.cursor.row;
      cursorCol = view.cursor.col;
    }
    sections.push({ text: view.text, gap: true });
  } else if (card && !permission && (!busy || card.requestId)) {
    const view = questionCardView(card, width);
    if (view.cursor) {
      const before = stack(sections, width);
      cursorRow = before.length + (before.length > 0 ? 1 : 0) + view.cursor.row;
      cursorCol = view.cursor.col;
    }
    sections.push({ text: view.text, gap: true });
  } else if (picker && pickerOption && !permission) {
    sections.push({
      text: renderOptionPicker(
        PICKER_TEXT[picker.command],
        pickerOption.values,
        pickerOption.currentValue,
        picker.index,
        width,
      ),
      gap: true,
    });
  } else if (permission) {
    sections.push({ text: renderPermission(permissionTool, permission.options, permissionIndex, context), gap: true });
  } else {
    // /diff shows above the input box, which stays in view.
    if (panel?.kind === "diff") sections.push({ text: renderDiffPanel(panel.state, width, height - 2), gap: true });
    const shownEntry = search?.match ? search.pool[search.match.index] : undefined;
    const shown: EditorState = search
      ? shownEntry
        ? { value: shownEntry.display, cursor: search.match?.start ?? 0 }
        : search.draft.editor
      : editor;
    const input = renderInput(
      {
        value: shown.value,
        cursor: shown.cursor,
        ...(transcript.name ? { name: transcript.name } : {}),
        ...(shownEntry && search?.match
          ? { highlight: { start: search.match.start, end: search.match.start + [...search.query].length } }
          : {}),
        ...(queued.length > 0
          ? { placeholder: tokens.input.queuedPlaceholder }
          : busy
            ? {}
            : { placeholder: `Message ${info.agentName}` }),
        busy,
        shell: search ? !shownEntry && search.draft.shell : shellMode,
        // Room for the rules, the footer or command menu, and a little of the transcript above.
        maxRows: Math.max(3, height - 16),
        ...(browsing ? { ruleLabel: `History ${browsing.index + 1}/${history.length}` } : {}),
      },
      width,
    );
    const before = stack(sections, width);
    const inputTop = before.length + (before.length > 0 ? 1 : 0);
    const searchLabel = search
      ? (search.failed ? tokens.input.historyNoMatch : tokens.input.historySearch).replace("{query}", search.query)
      : undefined;
    if (searchLabel !== undefined) {
      // While searching, the cursor sits after the query in the footer.
      cursorRow = inputTop + input.text.split("\n").length;
      cursorCol = tokens.layout.inputFooterCol + visibleWidth(searchLabel);
    } else {
      cursorRow = inputTop + input.cursor.row;
      cursorCol = input.cursor.col;
    }
    sections.push({ text: input.text, gap: true });
    sections.push({
      text: menuOpen
        ? renderCommandMenu(commands, Math.min(menuIndex, Math.max(commands.length - 1, 0)), width)
        : mention
          ? renderMentionMenu(
              mention.suggestions,
              mention.byPath ? Math.min(Math.max(0, mentionIndex), mention.suggestions.length - 1) : mentionIndex,
              width,
              !mention.byPath,
            )
          : renderFooter(
              {
                ...(modeStyle ? { mode: modeStyle } : {}),
                canCycle: (transcript.modes?.available.length ?? 0) > 1,
                working: busy,
                shell: search ? false : shellMode,
                ...(background > 0 ? { background } : {}),
                ...(modelName || effortName ? { right: [modelName, effortName].filter(Boolean).join(" · ") } : {}),
                ...(footerMessage ? { message: footerMessage } : {}),
                ...(footerHint ? { hint: footerHint } : {}),
                ...(searchLabel !== undefined ? { search: searchLabel } : {}),
              },
              width,
            ),
      gap: false,
    });
  }

  // The live area stays shorter than the terminal: a taller frame would be redrawn from the top of the
  // screen on every update and leave copies of itself in the scrollback. The top is cut instead; it is
  // printed in full once the block settles.
  // One row goes to the blank line above the live area and one stays free below it.
  const all = stack(sections, width);
  const limit = height - 2;
  const dropped = Math.max(0, all.length - limit);
  const visible = dropped > 0 ? all.slice(dropped) : all;
  const cursor =
    cursorRow !== undefined && !transcript.exited && cursorRow - dropped >= 0
      ? { x: cursorCol, y: 1 + cursorRow - dropped }
      : undefined;
  setCursorPosition(cursor);

  return (
    <>
      <Static key={redraws.current} items={staticEntries}>
        {(entry) => (
          <Box key={entry.key} marginTop={entry.gap ? 1 : 0}>
            <Text>{entry.text}</Text>
          </Box>
        )}
      </Static>
      <Box marginTop={1}>
        <Text>{visible.join("\n")}</Text>
      </Box>
    </>
  );
}
