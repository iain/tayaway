// A DELETE that finds its object already gone: deleted by another device
// or user (410, while the server still records the deletion), or never
// there (404). That's the outcome the delete wanted.
export function deletesSomethingGone(
  method: string,
  status: unknown
): status is 404 | 410 {
  return method === 'DELETE' && (status === 404 || status === 410)
}
