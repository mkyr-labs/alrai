import { useState } from "react";

export default function Echo({ run }: { run: (command: string, args: object) => Promise<unknown> }) {
  const [word, setWord] = useState("");
  return <section className="card placeholder"><h1>Echo</h1>
    <button className="btn primary" onClick={async () => setWord(String(await run("say", { word: "Hello" })))}>Say hello</button>
    <p>{word}</p>
  </section>;
}
