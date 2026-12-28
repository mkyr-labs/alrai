export function echo(_home: string, input: { command: "say"; word: string }) {
  return input.word;
}
