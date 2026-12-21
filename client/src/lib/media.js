// Media and print files load with a cookie the server sets at sign-in, so links carry no login.
export const mediaUrl = (path) => path || null;

// Download link for a print's saved sliced file (.gcode.3mf), or null if none was kept.
export function printFileUrl(arch) {
  if (!arch || !arch.print_file_path) return null;
  return `/api/archives/${arch.id}/file`;
}
