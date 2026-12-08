export function isImagePath(path: string): boolean {
  return /\.(png|jpe?g|webp|gif|svg)$/iu.test(path.trim());
}
