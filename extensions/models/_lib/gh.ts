/**
 * The one way adr-coverage reaches GitHub: the gh CLI, signed in by the
 * person running it. Tests pass a fake `Gh` instead of {@link makeRealGh}.
 *
 * @module
 */

/** What one gh call gave back. `code` is null when it never ran or was killed. */
export interface GhResult {
  /** The exit code, or null if gh could not start or hit its time limit. */
  code: number | null;
  /** Standard output, up to {@link MAX_OUTPUT} bytes (the end of it for long output). */
  stdout: string;
  /** Standard error, up to {@link MAX_OUTPUT} bytes. */
  stderr: string;
  /** True when the call was killed at its time limit. */
  timedOut: boolean;
}

/** Options for one gh call. */
export interface GhOptions {
  /** Time limit in milliseconds; {@link DEFAULT_TIMEOUT_MS} when left out. */
  timeoutMs?: number;
}

/** Runs gh with these arguments. */
export type Gh = (args: string[], options?: GhOptions) => Promise<GhResult>;

/** The time limit of one gh call unless the caller sets another. */
export const DEFAULT_TIMEOUT_MS = 15_000;

/** The most output kept from one stream. Longer output keeps its end. */
export const MAX_OUTPUT = 8 * 1024 * 1024;

async function readTail(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<string> {
  const reader = stream.getReader();
  const cancel = () => reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      while (size - chunks[0].length >= MAX_OUTPUT) {
        size -= chunks.shift()!.length;
      }
    }
  } catch {
    // Cancelled at the time limit: keep what was read.
  } finally {
    signal.removeEventListener("abort", cancel);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(
    size > MAX_OUTPUT ? all.subarray(size - MAX_OUTPUT) : all,
  );
}

/**
 * The caller's variables compareBlobs' gh keeps: where to find its own
 * sign-in (its config folder, or a token it was given), the PATH, and how to
 * reach GitHub (proxy and certificate settings). GH_HOST, the enterprise
 * tokens, GH_DEBUG, the pager and everything else are left out, so no
 * variable points gh at another host, prints its requests, or pipes its
 * output. gh's own config is the caller's and is trusted as theirs.
 */
const KEPT = [
  "PATH",
  "HOME",
  "XDG_CONFIG_HOME",
  "GH_CONFIG_DIR",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

/** gh's environment, built from the caller's. Exported for its tests. */
export function ghEnv(env: Record<string, string>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const k of KEPT) if (env[k] !== undefined) kept[k] = env[k];
  return {
    ...kept,
    GH_PROMPT_DISABLED: "1",
    NO_COLOR: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_PAGER: "cat",
  };
}

/**
 * An `api` call for github.com, whatever GH_HOST says. gh's own config, such
 * as its `api_host` or `http_unix_socket`, can still change where the call
 * goes; it is the caller's and is trusted as theirs.
 */
export function pinned(args: string[]): string[] {
  return args[0] === "api"
    ? ["api", "--hostname", "github.com", ...args.slice(1)]
    : args;
}

/** How one call starts gh: its arguments and its environment. */
type Launch = (args: string[]) => {
  args: string[];
  clearEnv: boolean;
  env: Record<string, string>;
};

/**
 * The `run` method's gh, as it has always been: the caller's whole
 * environment, with prompts, colour and the update notice turned off, and the
 * arguments as given. gh uses its own sign-in; no token is read or passed
 * here.
 */
export function makeRealGh(path = "gh"): Gh {
  return makeGh(path, (args) => ({
    args,
    clearEnv: false,
    env: {
      GH_PROMPT_DISABLED: "1",
      NO_COLOR: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
    },
  }));
}

/**
 * compareBlobs' gh: only {@link ghEnv} of the caller's environment, and
 * {@link pinned} arguments. gh uses its own sign-in; no token is read or
 * shown here.
 */
export function makeBlobGh(
  path = "gh",
  env: () => Record<string, string> = () => Deno.env.toObject(),
): Gh {
  return makeGh(path, (args) => ({
    args: pinned(args),
    clearEnv: true,
    env: ghEnv(env()),
  }));
}

/**
 * Runs the gh CLI at `path` as `launch` says. At the time limit gh is killed
 * and its output streams are cancelled, so a child that holds them open
 * can't keep the run waiting.
 */
function makeGh(path: string, launch: Launch): Gh {
  return async (args, options = {}) => {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let child: Deno.ChildProcess;
    try {
      // swamp-quality-ignore deno-command
      child = new Deno.Command(path, {
        ...launch(args),
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
      }).spawn();
    } catch (error) {
      return {
        code: null,
        stdout: "",
        stderr: `gh could not start: ${
          error instanceof Error ? error.message : String(error)
        }`,
        timedOut: false,
      };
    }
    const stop = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
      stop.abort();
    }, timeoutMs);
    try {
      const [stdout, stderr, status] = await Promise.all([
        readTail(child.stdout, stop.signal),
        readTail(child.stderr, stop.signal),
        child.status,
      ]);
      return { code: timedOut ? null : status.code, stdout, stderr, timedOut };
    } finally {
      clearTimeout(timer);
    }
  };
}
