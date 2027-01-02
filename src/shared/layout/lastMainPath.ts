let lastMainPath = "/";

export function rememberMainPath(path: string) {
  if (!path.startsWith("/memory")) lastMainPath = path || "/";
}

export function readLastMainPath() {
  if (!lastMainPath || lastMainPath.startsWith("/memory")) return "/";
  return lastMainPath;
}
