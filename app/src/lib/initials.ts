/** The owner's initials for the letter avatar (side column, phone Home): "Khalil" → "K", "Ana Silva" → "AS". */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || 'ME'
}
