// Favourite projects, kept at the top of the Projects list. Stored per browser.
const KEY = 'sketchpad.favorites';

export function readFavorites() {
  try {
    const value = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function writeFavorites(ids) {
  try {
    localStorage.setItem(KEY, JSON.stringify(ids));
  } catch {
    // Storage blocked: favourites last until reload.
  }
}

export function toggleFavorite(ids, id) {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}

/** Favourites first, each group keeping its original order. */
export function sortFavoritesFirst(projects, ids) {
  const set = new Set(ids);
  return [...projects.filter((p) => set.has(p.id)), ...projects.filter((p) => !set.has(p.id))];
}
