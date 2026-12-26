// Only for displaying Alrai's observations. The stored wording goes back to the
// model unchanged, where "you" refers to the assistant.
const verbs: Record<string, string> = {
  is: "are", was: "were", has: "have", does: "do", goes: "go",
  "isn't": "aren't", "wasn't": "weren't", "hasn't": "haven't", "doesn't": "don't",
};

function secondPerson(word: string) {
  const verb = word.replace("’", "'");
  if (Object.hasOwn(verbs, verb)) return verbs[verb];
  if (/(?:ss|us|as|is)$/.test(verb)) return word;
  return word.replace(/([^aeiou])ies$/, "$1y").replace(/(ch|sh|ss|x|z)es$|s$/, "$1");
}

export function memoryText(text: string) {
  return text.replace(/\b([Tt])he member\b(?:([’']s)\b|((?: (?:now|often|always|usually|currently|also|still|only))*) ([a-z]+(?:[’']t)?)\b)?/g,
    (_, initial, possessive, adverbs, verb) => {
      const you = initial === "T" ? "You" : "you";
      if (possessive) return you + "r";
      return verb ? you + adverbs + " " + secondPerson(verb) : you;
    });
}
