// Electron partition directories may live on case-insensitive filesystems. Escape
// upper-case bytes and separators too, so distinct ids cannot alias one directory.
function segment(id: string) {
  if (!id.trim()) throw new Error("Browser scope requires both server and workspace ids");
  return Array.from(new TextEncoder().encode(id.trim()), (byte) => {
    const char = String.fromCharCode(byte);
    return /[a-z0-9-]/.test(char) ? char : "_" + byte.toString(16).padStart(2, "0");
  }).join("");
}

export function browserWorkspacePartition(base: string, serverId: string, workspaceId: string) {
  return base + "~" + segment(serverId) + "~" + segment(workspaceId);
}

export function browserProfileBinding(profileSlug: string, workspaceId?: string) {
  return workspaceId === undefined ? profileSlug : profileSlug + "~" + segment(workspaceId);
}
