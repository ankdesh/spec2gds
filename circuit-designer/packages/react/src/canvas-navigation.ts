export function canvasArrowOffset(key: string, grid: number, large: boolean) {
  const distance = grid * (large ? 10 : 1);
  switch (key) {
    case "ArrowLeft": return { x: -distance, y: 0 };
    case "ArrowRight": return { x: distance, y: 0 };
    case "ArrowUp": return { x: 0, y: -distance };
    case "ArrowDown": return { x: 0, y: distance };
    default: return undefined;
  }
}
