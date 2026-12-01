export const parseDirtySourceFiles = porcelain => porcelain
  .split(/\r?\n/u)
  .filter(Boolean)
  .map(line => line.slice(3));
