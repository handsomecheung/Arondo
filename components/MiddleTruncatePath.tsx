import { splitPathForMiddleTruncate } from "@/lib/homeUtils";

export default function MiddleTruncatePath({ path, className }: { path: string; className?: string }) {
  const { prefix, suffix } = splitPathForMiddleTruncate(path);
  return (
    <span className={`middle-truncate ${className || ""}`} title={path}>
      <span className="middle-truncate-prefix">{prefix}</span>
      <span className="middle-truncate-suffix">{suffix}</span>
    </span>
  );
}
