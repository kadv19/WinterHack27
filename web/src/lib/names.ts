export function firstNameFromVolunteerId(volunteerId: string | undefined | null): string {
  if (!volunteerId) return "Volunteer";
  const raw = volunteerId.trim();
  if (!raw) return "Volunteer";
  const afterColon = raw.includes(":") ? raw.split(":").pop()! : raw;
  const cleaned = afterColon
    .replace(/^volunteer[-_]?/i, "")
    .replace(/[-_]+/g, " ")
    .trim();
  if (!cleaned || cleaned.toLowerCase() === "mock") return "Volunteer";
  const first = cleaned.split(/\s+/)[0]!;
  return first.charAt(0).toUpperCase() + first.slice(1);
}
