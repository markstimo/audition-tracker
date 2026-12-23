const LETTER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ACCIDENTAL = { bb: -2, b: -1, "": 0, "#": 1, x: 2 };
const PITCH = /^([A-G])(bb|b|#|x)?(-1|[0-9])$/;

export function pitchNumber(pitch) {
  const match = PITCH.exec(pitch ?? "");
  if (!match) return null;
  return (Number(match[3]) + 1) * 12 + LETTER[match[1]] + ACCIDENTAL[match[2] ?? ""];
}

export function pitchBelow(low, high) {
  const a = pitchNumber(low);
  const b = pitchNumber(high);
  return a !== null && b !== null && a < b;
}

export function transpose(pitch, semitones) {
  const value = pitchNumber(pitch);
  if (value === null) return null;
  const next = value + semitones;
  const octave = Math.floor(next / 12) - 1;
  const names = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
  const name = names[((next % 12) + 12) % 12];
  return `${name}${octave}`;
}
