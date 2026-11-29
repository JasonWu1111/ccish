export interface ParsedSessionArgs {
  prompt?: string;
  resume?: string | true;
  continue: boolean;
  model?: string;
  addDirs: string[];
  cwd?: string;
  skipPermissions: boolean;
  print: boolean;
  passthrough: string[];
}

export class ArgumentError extends Error {}

const SESSION_ID = /^[0-9a-f]{8}(-?[0-9a-f]{4}){3}-?[0-9a-f]{12}$/iu;

/** Parses the arguments after `ccish <agent>`. Everything after `--` goes to the agent unchanged. */
export function parseSessionArgs(argv: readonly string[]): ParsedSessionArgs {
  const result: ParsedSessionArgs = {
    continue: false,
    addDirs: [],
    skipPermissions: false,
    print: false,
    passthrough: [],
  };
  const words: string[] = [];
  const takeValue = (flag: string, inline: string | undefined, next: () => string | undefined): string => {
    const value = inline ?? next();
    if (value === undefined || value === "") throw new ArgumentError(`${flag} needs a value`);
    return value;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--") {
      result.passthrough = argv.slice(i + 1);
      break;
    }
    const [flag, inline] =
      arg.startsWith("--") && arg.includes("=")
        ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
        : [arg, undefined];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("-")) return undefined;
      i++;
      return value;
    };
    switch (flag) {
      case "-p":
      case "--print":
        result.print = true;
        break;
      case "-c":
      case "--continue":
        result.continue = true;
        break;
      case "--resume": {
        if (inline !== undefined) result.resume = inline;
        else if (argv[i + 1] !== undefined && SESSION_ID.test(argv[i + 1] as string))
          result.resume = argv[++i] as string;
        else result.resume = true;
        break;
      }
      case "--model":
        result.model = takeValue(flag, inline, next);
        break;
      case "--add-dir":
        result.addDirs.push(takeValue(flag, inline, next));
        break;
      case "--cwd":
        result.cwd = takeValue(flag, inline, next);
        break;
      case "--dangerously-skip-permissions":
        result.skipPermissions = true;
        break;
      default:
        if (arg.startsWith("-") && arg !== "-") throw new ArgumentError(`unknown option ${flag}`);
        words.push(arg);
    }
  }
  if (words.length > 0) result.prompt = words.join(" ");
  if (result.continue && result.resume !== undefined) throw new ArgumentError("use either --continue or --resume");
  return result;
}
