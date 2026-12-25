/**
 * Setlist Module
 * Handles setlist management, drag-drop reordering
 */

let currentSetlist = [];
let tempSetlist = [];
const setlistLabel = 'current_weekend';
const OFFLINE_CACHE_TTL_MS = 5 * 60 * 60 * 1000;
let isPrefetchingSetlist = false;
let activePrefetchPromise = null;
let pendingPrefetchOrgId = null;
const STANDARD_KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

function safeSetItem(key, value)
{
    if (typeof window.safeStorageSet === 'function')
    {
        return window.safeStorageSet(key, value);
    }
    try
    {
        localStorage.setItem(key, value);
        return true;
    } catch (e)
    {
        console.warn('localStorage.setItem failed:', key, e);
        return false;
    }
}

function getSongCacheKey(organizationId, songIdentifier)
{
    return `cachedSong_${organizationId}_${songIdentifier}`;
}

function readSongCache(organizationId, songIdentifier)
{
    if (!organizationId || !songIdentifier) return null;
    const cacheKey = getSongCacheKey(organizationId, songIdentifier);
    const cachedData = localStorage.getItem(cacheKey);
    if (!cachedData) return null;
    try
    {
        return JSON.parse(cachedData);
    } catch (e)
    {
        console.warn('Invalid cached song data', e);
        return null;
    }
}

async function prefetchSetlistSongs(organizationId)
{
    const orgId = organizationId || window.activeOrganizationId || localStorage.getItem('activeOrganizationId');
    if (!orgId || !Array.isArray(currentSetlist) || currentSetlist.length === 0) return;

    if (!navigator.onLine)
    {
        updateTableOneWithSetlist();
        return;
    }

    if (isPrefetchingSetlist)
    {
        pendingPrefetchOrgId = orgId;
        if (activePrefetchPromise)
        {
            await activePrefetchPromise;
        }
        return;
    }

    const supabaseClient = window.getSupabaseClient();
    if (!supabaseClient) return;

    const songIdentifiers = [...new Set(currentSetlist
        .map(item => item?.songName)
        .filter(Boolean))];

    if (songIdentifiers.length === 0) return;

    // Always re-fetch all setlist songs when online to ensure fresh cache
    const identifiersToFetch = songIdentifiers;

    isPrefetchingSetlist = true;
    const now = Date.now();

    activePrefetchPromise = (async () =>
    {
        try
        {
            const { data, error } = await supabaseClient
                .from('songs')
                .select('song_identifier, display_name, chords_content, lyrics_content')
                .eq('organization_id', orgId)
                .in('song_identifier', identifiersToFetch);

            if (error) throw error;

            const expiresAt = now + OFFLINE_CACHE_TTL_MS;
            let setlistDisplayNamesUpdated = false;

            (data || []).forEach(song =>
            {
                const cachePayload = {
                    songIdentifier: song.song_identifier,
                    displayName: song.display_name || '',
                    chordsContent: song.chords_content || '',
                    lyricsContent: song.lyrics_content || '',
                    cachedAt: now,
                    expiresAt: expiresAt
                };
                safeSetItem(getSongCacheKey(orgId, song.song_identifier), JSON.stringify(cachePayload));

                // Ensure setlist display names stay synced with the song database
                currentSetlist.forEach(item =>
                {
                    if (item && item.songName === song.song_identifier && song.display_name && item.displayName !== song.display_name)
                    {
                        item.displayName = song.display_name;
                        setlistDisplayNamesUpdated = true;
                    }
                });
            });

            if (setlistDisplayNamesUpdated)
            {
                safeSetItem(`cachedSetlist_${orgId}`, JSON.stringify(currentSetlist));
            }

            // Re-render setlist table to show cached badges
            updateTableOneWithSetlist();
        } catch (e)
        {
            console.warn('Setlist prefetch failed. Songs may be unavailable offline.', e);
        } finally
        {
            isPrefetchingSetlist = false;
            activePrefetchPromise = null;
            if (pendingPrefetchOrgId)
            {
                const nextOrgId = pendingPrefetchOrgId;
                pendingPrefetchOrgId = null;
                await prefetchSetlistSongs(nextOrgId);
            }
        }
    })();

    await activePrefetchPromise;
}

async function loadSetlistFromSupabase(organizationId)
{
    const supabaseClient = window.getSupabaseClient();
    if (!supabaseClient) return;

    // If no organization is selected, clear the setlist and return
    if (!organizationId)
    {
        currentSetlist = [];
        updateTableOneWithSetlist();
        return;
    }

    // --- INSTANT CACHE LOAD ---
    const cacheKey = `cachedSetlist_${organizationId}`;
    const cachedData = localStorage.getItem(cacheKey);
    if (cachedData)
    {
        try
        {
            console.log("Loading setlist from cache...");
            currentSetlist = JSON.parse(cachedData);
            updateTableOneWithSetlist(); // Render immediately
        } catch (e) { console.warn("Invalid cached setlist", e); }
    }

    if (!navigator.onLine)
    {
        updateTableOneWithSetlist();
        return;
    }

    try
    {
        const abortController = new AbortController();
        const timeoutId = setTimeout(() => abortController.abort(), 3000);

        const { data, error } = await supabaseClient.from('setlists').select('songs')
            .eq('organization_id', organizationId)
            .eq('label', setlistLabel).maybeSingle()
            .abortSignal(abortController.signal);

        clearTimeout(timeoutId);

        if (error) throw error;
        currentSetlist = (data && data.songs) ? data.songs : [];

        // Update Cache
        safeSetItem(cacheKey, JSON.stringify(currentSetlist));

    } catch (e)
    {
        const isAbort = e.name === 'AbortError' || (e.message && typeof e.message === 'string' && e.message.includes('AbortError'));
        if (isAbort)
        {
            console.warn("Setlist fetch timed out. Using cache.");
        } else
        {
            console.error("Error loading setlist", e);
        }
        // If it timed out or failed offline, don't clear the list if we already have something
    }
    updateTableOneWithSetlist();
    await prefetchSetlistSongs(organizationId);
}

async function saveSetlistToSupabase()
{
    const supabaseClient = window.getSupabaseClient();
    const organizationId = window.activeOrganizationId || localStorage.getItem('activeOrganizationId');

    if (!supabaseClient || !organizationId)
    {
        console.error("Cannot save setlist: No active organization.");
        return false;
    }

    // --- CRITICAL: Update Cache Immediately ---
    // If we rely only on the DB save, a refresh before the save completes (or on timeout)
    // will revert to the old cache.
    const cacheKey = `cachedSetlist_${organizationId}`;
    safeSetItem(cacheKey, JSON.stringify(currentSetlist));

    try
    {
        const { error } = await supabaseClient.from('setlists').upsert({
            organization_id: organizationId,
            label: setlistLabel,
            songs: currentSetlist
        }, { onConflict: 'organization_id, label' });

        if (error) throw error;
        console.log('Setlist saved successfully.');
        updateTableOneWithSetlist();
        await prefetchSetlistSongs(organizationId);
        return true;
    } catch (error)
    {
        console.error('Error saving setlist:', error);
        alert('Failed to save setlist.');
        throw error;
    }
}

function updateTableOneWithSetlist()
{
    const tableOneBody = document.querySelector('#tableone tbody');
    if (!tableOneBody) return;
    tableOneBody.innerHTML = '';
    const orgId = window.activeOrganizationId || localStorage.getItem('activeOrganizationId');
    if (!Array.isArray(currentSetlist) || currentSetlist.length === 0)
    {
        const msg = orgId
            ? 'Setlist is empty for this weekend.'
            : 'Please select a church to view the setlist.';
        tableOneBody.innerHTML = `<tr><td colspan="3" class="text-center">${msg}</td></tr>`;
        return;
    }
    currentSetlist.forEach(item =>
    {
        const { songName, displayName = 'Unknown Song', key = '?' } = item || {};
        if (!songName) return;

        const row = tableOneBody.insertRow();

        const titleCell = row.insertCell();
        const titleLink = document.createElement('a');
        titleLink.href = '#';
        titleLink.className = 'song-title-link';
        titleLink.dataset.songIdentifier = songName;
        titleLink.dataset.contentType = 'chords';
        titleLink.textContent = displayName;
        titleCell.appendChild(titleLink);

        const keyCell = row.insertCell();
        keyCell.className = 'text-center selected-key';
        keyCell.textContent = key;

        const chordsCell = row.insertCell();
        chordsCell.className = 'text-center';
        const chordsLink = document.createElement('a');
        chordsLink.href = '#';
        chordsLink.dataset.songIdentifier = songName;
        chordsLink.dataset.contentType = 'chords';
        chordsLink.title = 'Chords';
        const musicIcon = document.createElement('i');
        musicIcon.className = 'fa-solid fa-music';
        chordsLink.appendChild(musicIcon);
        chordsCell.appendChild(chordsLink);

        // Show cached dot whenever offline content exists (regardless of 5-hour TTL)
        if (orgId)
        {
            const cached = readSongCache(orgId, songName);
            if (cached && (cached.chordsContent || cached.lyricsContent))
            {
                const isFresh = !!(cached.expiresAt && cached.expiresAt > Date.now());
                const badgeIcon = document.createElement('i');
                badgeIcon.className = 'fa-solid fa-circle cached-badge';
                badgeIcon.title = isFresh ? 'Available offline' : 'Available offline (cached earlier)';
                chordsCell.appendChild(document.createTextNode(' '));
                chordsCell.appendChild(badgeIcon);
            }
        }
    });
}

function renderSetlistUI()
{
    const currentSetlistItemsUl = document.getElementById('current-setlist-items');
    if (!currentSetlistItemsUl) return;
    currentSetlistItemsUl.innerHTML = '';
    if (!Array.isArray(tempSetlist) || tempSetlist.length === 0)
    {
        const emptyLi = document.createElement('li');
        emptyLi.textContent = 'Setlist is empty.';
        currentSetlistItemsUl.appendChild(emptyLi);
        return;
    }
    tempSetlist.forEach((item, index) =>
    {
        const listItem = document.createElement('li');
        listItem.dataset.index = String(index);

        const headerDiv = document.createElement('div');
        headerDiv.className = 'setlist-item-header';

        const numSpan = document.createElement('span');
        numSpan.className = 'setlist-item-num';
        numSpan.textContent = `${index + 1}.`;

        const nameSpan = document.createElement('span');
        nameSpan.className = 'song-name';
        nameSpan.textContent = item.displayName || 'Unknown Song';

        headerDiv.appendChild(numSpan);
        headerDiv.appendChild(nameSpan);

        const actionsDiv = document.createElement('div');
        actionsDiv.className = 'setlist-item-actions';

        const keySelect = document.createElement('select');
        keySelect.className = 'setlist-item-key-select';
        keySelect.dataset.index = String(index);
        keySelect.setAttribute('aria-label', `Key for ${item.displayName || 'song'}`);

        const keyOptions = [...STANDARD_KEYS];
        if (item.key && !keyOptions.includes(item.key))
        {
            keyOptions.push(item.key);
        }
        keyOptions.forEach(k =>
        {
            const opt = document.createElement('option');
            opt.value = k;
            opt.textContent = k;
            if (k === item.key) opt.selected = true;
            keySelect.appendChild(opt);
        });

        const moveUpBtn = document.createElement('button');
        moveUpBtn.type = 'button';
        moveUpBtn.className = 'move-up-btn';
        moveUpBtn.dataset.index = String(index);
        moveUpBtn.setAttribute('aria-label', 'Move up');
        moveUpBtn.title = 'Move up';
        const upIcon = document.createElement('i');
        upIcon.className = 'fa-solid fa-arrow-up';
        upIcon.setAttribute('aria-hidden', 'true');
        moveUpBtn.appendChild(upIcon);
        if (index === 0) moveUpBtn.disabled = true;

        const moveDownBtn = document.createElement('button');
        moveDownBtn.type = 'button';
        moveDownBtn.className = 'move-down-btn';
        moveDownBtn.dataset.index = String(index);
        moveDownBtn.setAttribute('aria-label', 'Move down');
        moveDownBtn.title = 'Move down';
        const downIcon = document.createElement('i');
        downIcon.className = 'fa-solid fa-arrow-down';
        downIcon.setAttribute('aria-hidden', 'true');
        moveDownBtn.appendChild(downIcon);
        if (index === tempSetlist.length - 1) moveDownBtn.disabled = true;

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'remove-song-btn';
        removeBtn.dataset.index = String(index);
        removeBtn.setAttribute('aria-label', `Remove ${item.displayName || 'song'}`);
        const trashIcon = document.createElement('i');
        trashIcon.className = 'fa-solid fa-trash-can';
        trashIcon.setAttribute('aria-hidden', 'true');
        removeBtn.appendChild(trashIcon);
        removeBtn.appendChild(document.createTextNode(' Remove'));

        actionsDiv.appendChild(keySelect);
        actionsDiv.appendChild(moveUpBtn);
        actionsDiv.appendChild(moveDownBtn);
        actionsDiv.appendChild(removeBtn);

        listItem.appendChild(headerDiv);
        listItem.appendChild(actionsDiv);
        currentSetlistItemsUl.appendChild(listItem);
    });
}

function addSongToSetlist(songFileIdentifier, displayName, key)
{
    const songSearchInput = document.getElementById('song-search-input');
    tempSetlist.push({ songName: songFileIdentifier, displayName: displayName, key: key });
    renderSetlistUI();
    songSearchInput.value = '';
}

// Export functions
window.setlistModule = {
    loadSetlistFromSupabase,
    saveSetlistToSupabase,
    prefetchSetlistSongs,
    updateTableOneWithSetlist,
    renderSetlistUI,
    addSongToSetlist,
    getCurrentSetlist: () => currentSetlist,
    setCurrentSetlist: (newSetlist) => { currentSetlist = newSetlist; },
    initSetlistEdit: () => { tempSetlist = JSON.parse(JSON.stringify(currentSetlist)); },
    getTempSetlist: () => tempSetlist,
    setTempSetlist: (newSetlist) => { tempSetlist = newSetlist; },
    getSongCacheKey,
    readSongCache,
    OFFLINE_CACHE_TTL_MS
};
