export function createWindowLimiter(max: number, windowMs: number) {
  const stamps: number[] = [];
  return function allow(now = Date.now()): boolean {
    const cutoff = now - windowMs;
    while (stamps.length > 0 && stamps[0] < cutoff) stamps.shift();
    if (stamps.length >= max) return false;
    stamps.push(now);
    return true;
  };
}
