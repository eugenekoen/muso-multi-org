/**
 * Shared Utility Functions
 * Provides XSS escaping, quota-safe localStorage writes, and title slugification.
 */

/**
 * Escapes HTML special characters to prevent XSS when building HTML strings.
 * @param {*} str
 * @returns {string}
 */
function escapeHtml(str)
{
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Safely writes to localStorage. If quota is exceeded, prunes the oldest half
 * (minimum 5) of cachedSong_* entries sorted by cachedAt and retries once.
 * @param {string} key
 * @param {string} value
 * @returns {boolean} True if write succeeded, false otherwise.
 */
function safeStorageSet(key, value)
{
    try
    {
        localStorage.setItem(key, value);
        return true;
    } catch (e)
    {
        console.warn(`safeStorageSet failed for "${key}", attempting cache prune...`, e);
        try
        {
            const cachedSongEntries = [];
            for (let i = 0; i < localStorage.length; i++)
            {
                const k = localStorage.key(i);
                if (k && k.startsWith('cachedSong_'))
                {
                    let cachedAt = 0;
                    try
                    {
                        const parsed = JSON.parse(localStorage.getItem(k));
                        if (parsed && typeof parsed.cachedAt === 'number')
                        {
                            cachedAt = parsed.cachedAt;
                        }
                    } catch (_)
                    {
                        cachedAt = 0;
                    }
                    cachedSongEntries.push({ key: k, cachedAt });
                }
            }

            if (cachedSongEntries.length === 0)
            {
                console.warn(`safeStorageSet: no cachedSong_* entries to prune for "${key}".`);
                return false;
            }

            cachedSongEntries.sort((a, b) => a.cachedAt - b.cachedAt);
            const pruneCount = Math.min(cachedSongEntries.length, Math.max(5, Math.ceil(cachedSongEntries.length / 2)));
            for (let i = 0; i < pruneCount; i++)
            {
                localStorage.removeItem(cachedSongEntries[i].key);
            }

            localStorage.setItem(key, value);
            console.log(`safeStorageSet: pruned ${pruneCount} oldest cachedSong_* entries and saved "${key}".`);
            return true;
        } catch (retryError)
        {
            console.warn(`safeStorageSet retry failed for "${key}":`, retryError);
            return false;
        }
    }
}

/**
 * Normalizes a song title into a URL/database-safe slug identifier.
 * @param {string} title
 * @returns {string}
 */
function slugifySongTitle(title)
{
    if (!title) return '';
    return String(title)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

window.escapeHtml = escapeHtml;
window.safeStorageSet = safeStorageSet;
window.slugifySongTitle = slugifySongTitle;
