const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const DATETIME =
  /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$/;

export function isDateOnly(value) {
  return typeof value === "string" && DATE.test(value);
}

export function isDateTime(value) {
  return typeof value === "string" && DATETIME.test(value);
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function isRealDate(value) {
  const match = DATE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

export function isRealDateTime(value) {
  const match = DATETIME.exec(value);
  if (!match) return false;
  if (!isRealDate(`${match[1]}-${match[2]}-${match[3]}`)) return false;
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (match[7] !== "Z") {
    const offsetHour = Number(match[7].slice(1, 3));
    const offsetMinute = Number(match[7].slice(4, 6));
    if (offsetHour > 14 || offsetMinute > 59) return false;
  }
  return !Number.isNaN(Date.parse(value));
}

export function isIanaTimeZone(zone) {
  if (typeof zone !== "string" || !zone) return false;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function partsInZone(instant, timeZone) {
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const parts = Object.fromEntries(formatted.map((part) => [part.type, part.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

// Offset of `timeZone` at `instant`, in minutes east of UTC.
export function zoneOffsetMinutes(instant, timeZone) {
  const parts = partsInZone(instant, timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((asUtc - instant.getTime()) / 60000);
}

export function parseOffsetMinutes(value) {
  const match = DATETIME.exec(value);
  if (!match) return null;
  if (match[7] === "Z") return 0;
  const sign = match[7][0] === "-" ? -1 : 1;
  return sign * (Number(match[7].slice(1, 3)) * 60 + Number(match[7].slice(4, 6)));
}

export function offsetMatchesZone(value, timeZone) {
  if (!isDateTime(value) || !isRealDateTime(value) || !isIanaTimeZone(timeZone)) return false;
  return parseOffsetMinutes(value) === zoneOffsetMinutes(new Date(value), timeZone);
}

// A date alone means that calendar day in `timeZone`. `endOfDay` is used for
// deadlines and window closes; other dates use the start of the day.
export function instantOf(value, timeZone, endOfDay = false) {
  if (value == null) return null;
  if (isDateTime(value) && isRealDateTime(value)) return new Date(value);
  if (!isDateOnly(value) || !isRealDate(value) || !isIanaTimeZone(timeZone)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const guess = Date.UTC(year, month - 1, day, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0);
  const offset = zoneOffsetMinutes(new Date(guess), timeZone);
  return new Date(guess - offset * 60000);
}

export function datePortion(value) {
  if (typeof value !== "string") return null;
  if (isDateOnly(value)) return value;
  if (isDateTime(value)) return value.slice(0, 10);
  return null;
}

export function cycleWindow(cycle) {
  const match = /^([0-9]{4})-([0-9]{4})$/.exec(cycle ?? "");
  if (!match) return null;
  const first = Number(match[1]);
  const second = Number(match[2]);
  return { first, second, start: `${match[1]}-01-01`, end: `${match[2]}-08-31` };
}

export function daysBetween(earlier, later) {
  return (later.getTime() - earlier.getTime()) / 86400000;
}
