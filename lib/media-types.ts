const MIME_MAP: Record<string, string> = {
  // Images
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  // Audio
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  // Video
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
  ".mkv": "video/x-matroska",
  // Documents & Data
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".ts": "application/typescript; charset=utf-8",
  ".zip": "application/zip",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
  ".tgz": "application/gzip",
  ".bz2": "application/x-bzip2",
  ".xz": "application/x-xz",
  ".7z": "application/x-7z-compressed",
  ".rar": "application/vnd.rar",
  ".wasm": "application/wasm",
  ".sqlite": "application/vnd.sqlite3",
  ".sqlite3": "application/vnd.sqlite3",
  ".db": "application/octet-stream",
  ".bin": "application/octet-stream",
  ".exe": "application/vnd.microsoft.portable-executable",
  ".dmg": "application/x-apple-diskimage",
  ".iso": "application/x-iso9660-image",
};

// Known text and source code extensions
const TEXT_EXTENSIONS = new Set([
  // Web & UI
  ".html", ".htm", ".xhtml", ".xml", ".xsl", ".xslt", ".svg",
  ".css", ".scss", ".sass", ".less", ".styl", ".postcss",
  ".vue", ".svelte", ".astro",
  // JavaScript & TypeScript
  ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts",
  // Common programming languages
  ".py", ".pyw", ".rb", ".php", ".go", ".rs", ".java", ".kt", ".kts", ".scala", ".groovy",
  ".c", ".cpp", ".cc", ".cxx", ".h", ".hpp", ".hxx", ".cs", ".swift", ".m", ".mm",
  ".sh", ".bash", ".zsh", ".fish", ".bat", ".cmd", ".ps1", ".awk", ".sed",
  ".lua", ".pl", ".pm", ".r", ".dart", ".zig", ".nim", ".elm", ".clj", ".cljs", ".cljc", ".edn",
  ".erl", ".hrl", ".ex", ".exs", ".hs", ".lhs", ".lisp", ".lsp", ".scm", ".ss", ".rkt", ".cl",
  ".sql", ".graphql", ".gql", ".proto", ".thrift", ".sol", ".vy",
  ".v", ".sv", ".vhdl", ".vhd", ".f", ".for", ".f90", ".f95",
  // Templates
  ".jinja", ".jinja2", ".j2", ".twig", ".ejs", ".hbs", ".handlebars", ".mustache", ".erb", ".liquid", ".pug", ".jade",
  // Documents & Text
  ".txt", ".log", ".md", ".markdown", ".mdown", ".mdx", ".rst", ".adoc", ".asciidoc", ".tex", ".latex", ".org",
  ".csv", ".tsv", ".diff", ".patch",
  // Config & Data serialization
  ".json", ".json5", ".jsonc", ".jsonl", ".ndjson",
  ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".cnf", ".config", ".properties", ".prefs",
  ".env", ".lock", ".sum", ".mod",
  ".dockerfile", ".containerfile", ".editorconfig", ".gitattributes", ".gitignore", ".npmignore",
]);

// Known text filenames without extensions or special config filenames
const KNOWN_TEXT_BASENAMES = new Set([
  "dockerfile", "containerfile", "makefile", "gnumakefile", "rakefile", "gemfile",
  "procfile", "vagrantfile", "brewfile", "justfile",
  "license", "licence", "readme", "changelog", "authors", "contributors", "copying", "notice", "patents", "todo",
]);

export function getFileExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot >= 0 ? filename.slice(dot).toLowerCase() : "";
}

export function getMimeType(filename: string): string {
  const ext = getFileExtension(filename);
  return MIME_MAP[ext] || "application/octet-stream";
}

export function isImageFileName(filename: string): boolean {
  const ext = getFileExtension(filename);
  return [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".ico"].includes(ext);
}

export function isPdfFileName(filename: string): boolean {
  return getFileExtension(filename) === ".pdf";
}

export function isVideoFileName(filename: string): boolean {
  const ext = getFileExtension(filename);
  return [".mp4", ".webm", ".mov", ".m4v", ".mkv", ".ogg"].includes(ext);
}

export function isAudioFileName(filename: string): boolean {
  const ext = getFileExtension(filename);
  return [".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac"].includes(ext);
}

export function isMediaFileName(filename: string): boolean {
  return isImageFileName(filename) || isVideoFileName(filename) || isAudioFileName(filename) || isPdfFileName(filename);
}

export function isTextFileName(filename: string): boolean {
  const base = (filename.split("/").pop() || "").toLowerCase();
  if (!base) return false;

  // Exact known text filenames (e.g. Dockerfile, Makefile, LICENSE)
  if (KNOWN_TEXT_BASENAMES.has(base)) return true;

  // Dotfiles like .env, .env.local, .gitignore, .bashrc, .eslintrc
  if (base.startsWith(".env")) return true;
  if (base.endsWith("rc")) return true;
  if (base.startsWith(".") && !base.slice(1).includes(".")) return true;

  // Extension check
  const ext = getFileExtension(base);
  return TEXT_EXTENSIONS.has(ext);
}

/**
 * Elimination rule (Approach A):
 * If the file is NOT an image, video, audio, or PDF, AND is NOT recognized as a text/code file,
 * treat it as a non-previewable binary fallback file.
 */
export function isBinaryNonPreviewFileName(filename: string): boolean {
  if (isMediaFileName(filename)) {
    return false;
  }
  if (isTextFileName(filename)) {
    return false;
  }
  return true;
}
