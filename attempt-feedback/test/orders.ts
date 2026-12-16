// A, B, C register takes in order. Lowercase letters deliver their scores.
// One retry replays A's event. A score can only arrive after its take exists.
export function* orders(prefix = "", remaining = "ABCaabc"): Generator<string> {
  if (!remaining) yield prefix;
  for (const step of new Set(remaining)) {
    if (step === "B" && !prefix.includes("A")) continue;
    if (step === "C" && !prefix.includes("B")) continue;
    if (step === step.toLowerCase() && !prefix.includes(step.toUpperCase())) continue;
    yield* orders(prefix + step, remaining.replace(step, ""));
  }
}
