export function mediaUrl(path, token) {
  if (!path) return null;
  return `${path}?token=${token ?? ''}`;
}

// Download link for a print's saved sliced file (.gcode.3mf), or null if none was kept.
export function printFileUrl(arch, token) {
  if (!arch || !arch.print_file_path) return null;
  return `/api/archives/${arch.id}/file?token=${token ?? ''}`;
}
