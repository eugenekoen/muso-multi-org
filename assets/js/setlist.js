/**
 * Setlist Module
 * Handles setlist management, drag-drop reordering
 */

const DEFAULT_SETLIST_LABEL = 'current_weekend';
let activeSetlistLabel = DEFAULT_SETLIST_LABEL;
let allSetlists = [{ label: DEFAULT_SETLIST_LABEL, songs: [] }];
let currentSetlist = [];
let tempSetlist = [];
const OFFLINE_CACHE_TTL_MS = 5 * 60 * 60 * 1000;
let isPrefetchingSetlist = false;
let activePrefetchPromise = null;
let pendingPrefetchOrgId = null;
const STANDARD_KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

function formatSetlistName(label)
{
    if (!label || label === DEFAULT_SETLIST_LABEL) return 'This Weekend';
    return String(label);
}

function getAllSetlistsCacheKey(organizationId)
{
    return `cachedSetlists_${organizationId}`;
}

function getActiveLabelStorageKey(organizationId)
{
    return `activeSetlistLabel_${organizationId}`;
}

function normalizeSetlistsList(rows)
{
    const byLabel = new Map();

    (Array.isArray(rows) ? rows : []).forEach(row =>
    {
        if (!row || typeof row.label !== 'string') return;
        const label = row.label.trim();
        if (!label) return;
        const songs = Array.isArray(row.songs) ? row.songs : [];
        byLabel.set(label, { label, songs });
    });

    if (byLabel.size === 0)
    {
        return [{ label: DEFAULT_SETLIST_LABEL, songs: [] }];
    }

    const result = [];
    if (byLabel.has(DEFAULT_SETLIST_LABEL))
    {
        result.push(byLabel.get(DEFAULT_SETLIST_LABEL));
    }

    const others = Array.from(byLabel.values())
        .filter(item => item.label !== DEFAULT_SETLIST_LABEL)
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));

    return result.concat(others);
}

function persistSetlistsCache(organizationId)
{
    if (!organizationId) return;
    safeSetItem(getAllSetlistsCacheKey(organizationId), JSON.stringify(allSetlists));
    safeSetItem(`cachedSetlist_${organizationId}`, JSON.stringify(currentSetlist));
    safeSetItem(getActiveLabelStorageKey(organizationId), activeSetlistLabel);
}

function syncActiveSetlist(organizationId)
{
    if (organizationId)
    {
        const savedLabel = localStorage.getItem(getActiveLabelStorageKey(organizationId));
        if (savedLabel && allSetlists.some(s => s.label === savedLabel))
        {
            activeSetlistLabel = savedLabel;
        } else if (!allSetlists.some(s => s.label === activeSetlistLabel))
        {
            activeSetlistLabel = allSetlists[0]?.label || DEFAULT_SETLIST_LABEL;
        }
    } else
    {
        activeSetlistLabel = allSetlists[0]?.label || DEFAULT_SETLIST_LABEL;
    }

    const activeEntry = allSetlists.find(s => s.label === activeSetlistLabel) || allSetlists[0];
    activeSetlistLabel = activeEntry ? activeEntry.label : DEFAULT_SETLIST_LABEL;
    currentSetlist = activeEntry && Array.isArray(activeEntry.songs)
        ? JSON.parse(JSON.stringify(activeEntry.songs))
        : [];

    if (organizationId)
    {
        persistSetlistsCache(organizationId);
    }
}

function hasUnsavedChanges()
{
    return JSON.stringify(tempSetlist) !== JSON.stringify(currentSetlist);
}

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
    if (!orgId) return;

    const allSongNames = [];
    allSetlists.forEach(s =>
    {
        if (s && Array.isArray(s.songs))
        {
            s.songs.forEach(item => { if (item?.songName) allSongNames.push(item.songName); });
        }
    });
    currentSetlist.forEach(item => { if (item?.songName) allSongNames.push(item.songName); });

    const songIdentifiers = [...new Set(allSongNames)];
    if (songIdentifiers.length === 0) return;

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

                // Ensure display names stay synced across ALL setlists
                allSetlists.forEach(s =>
                {
                    if (!s || !Array.isArray(s.songs)) return;
                    s.songs.forEach(item =>
                    {
                        if (item && item.songName === song.song_identifier && song.display_name && item.displayName !== song.display_name)
                        {
                            item.displayName = song.display_name;
                            setlistDisplayNamesUpdated = true;
                        }
                    });
                });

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
                persistSetlistsCache(orgId);
            }

            // Re-render setlist table and tabs to show cached badges
            renderDashboardSetlistTabs();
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

    // If no organization is selected, clear all setlists and return
    if (!organizationId)
    {
        allSetlists = [{ label: DEFAULT_SETLIST_LABEL, songs: [] }];
        activeSetlistLabel = DEFAULT_SETLIST_LABEL;
        currentSetlist = [];
        renderDashboardSetlistTabs();
        updateTableOneWithSetlist();
        return;
    }

    // --- INSTANT CACHE LOAD ---
    const allCacheData = localStorage.getItem(getAllSetlistsCacheKey(organizationId));
    const legacyCacheData = localStorage.getItem(`cachedSetlist_${organizationId}`);
    if (allCacheData)
    {
        try
        {
            const parsed = JSON.parse(allCacheData);
            if (Array.isArray(parsed))
            {
                allSetlists = normalizeSetlistsList(parsed);
                syncActiveSetlist(organizationId);
                renderDashboardSetlistTabs();
                updateTableOneWithSetlist();
            }
        } catch (e) { console.warn("Invalid cached setlists", e); }
    } else if (legacyCacheData)
    {
        try
        {
            const parsedLegacy = JSON.parse(legacyCacheData);
            allSetlists = normalizeSetlistsList([{ label: DEFAULT_SETLIST_LABEL, songs: parsedLegacy }]);
            syncActiveSetlist(organizationId);
            renderDashboardSetlistTabs();
            updateTableOneWithSetlist();
        } catch (e) { console.warn("Invalid cached setlist", e); }
    }

    if (!navigator.onLine)
    {
        renderDashboardSetlistTabs();
        updateTableOneWithSetlist();
        return;
    }

    try
    {
        const abortController = new AbortController();
        const timeoutId = setTimeout(() => abortController.abort(), 3000);

        const { data, error } = await supabaseClient.from('setlists')
            .select('label, songs')
            .eq('organization_id', organizationId)
            .abortSignal(abortController.signal);

        clearTimeout(timeoutId);

        if (error) throw error;
        allSetlists = normalizeSetlistsList(data || []);
        syncActiveSetlist(organizationId);

    } catch (e)
    {
        const isAbort = e.name === 'AbortError' || (e.message && typeof e.message === 'string' && e.message.includes('AbortError'));
        if (isAbort)
        {
            console.warn("Setlist fetch timed out. Using cache.");
        } else
        {
            console.error("Error loading setlists", e);
        }
    }
    renderDashboardSetlistTabs();
    renderModalSetlistSelector();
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

    const existingIdx = allSetlists.findIndex(s => s.label === activeSetlistLabel);
    const songsCopy = JSON.parse(JSON.stringify(currentSetlist));
    if (existingIdx >= 0)
    {
        allSetlists[existingIdx].songs = songsCopy;
    } else
    {
        allSetlists = normalizeSetlistsList([...allSetlists, { label: activeSetlistLabel, songs: songsCopy }]);
    }

    // --- CRITICAL: Update Cache Immediately ---
    persistSetlistsCache(organizationId);

    try
    {
        const { error } = await supabaseClient.from('setlists').upsert({
            organization_id: organizationId,
            label: activeSetlistLabel,
            songs: currentSetlist
        }, { onConflict: 'organization_id, label' });

        if (error) throw error;
        console.log('Setlist saved successfully:', activeSetlistLabel);
        renderDashboardSetlistTabs();
        renderModalSetlistSelector();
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

function selectSetlist(label, options = {})
{
    const { fromModal = false } = options;
    const orgId = window.activeOrganizationId || localStorage.getItem('activeOrganizationId');
    const target = allSetlists.find(s => s.label === label);
    if (!target) return;

    activeSetlistLabel = target.label;
    currentSetlist = Array.isArray(target.songs)
        ? JSON.parse(JSON.stringify(target.songs))
        : [];

    if (orgId)
    {
        persistSetlistsCache(orgId);
    }

    renderDashboardSetlistTabs();
    updateTableOneWithSetlist();

    if (fromModal)
    {
        tempSetlist = JSON.parse(JSON.stringify(currentSetlist));
        renderModalSetlistSelector();
        renderSetlistUI();
    }
}

async function createSetlist(rawName)
{
    const supabaseClient = window.getSupabaseClient();
    const orgId = window.activeOrganizationId || localStorage.getItem('activeOrganizationId');
    if (!supabaseClient || !orgId)
    {
        return { ok: false, error: 'Please select a church first.' };
    }

    const cleanName = String(rawName || '').trim().replace(/\s+/g, ' ');
    if (!cleanName)
    {
        return { ok: false, error: 'Please enter a setlist name.' };
    }
    if (cleanName.length > 60)
    {
        return { ok: false, error: 'Setlist name must be 60 characters or fewer.' };
    }

    const lower = cleanName.toLowerCase();
    if (lower === DEFAULT_SETLIST_LABEL || lower === 'this weekend')
    {
        return { ok: false, error: 'That name is reserved for the default weekend setlist.' };
    }

    if (allSetlists.some(s => s.label.toLowerCase() === lower))
    {
        return { ok: false, error: `A setlist named "${cleanName}" already exists.` };
    }

    try
    {
        const { error } = await supabaseClient.from('setlists').upsert({
            organization_id: orgId,
            label: cleanName,
            songs: []
        }, { onConflict: 'organization_id, label' });

        if (error) throw error;

        allSetlists = normalizeSetlistsList([...allSetlists, { label: cleanName, songs: [] }]);
        selectSetlist(cleanName, { fromModal: true });
        return { ok: true, label: cleanName };
    } catch (error)
    {
        console.error('Error creating setlist:', error);
        return { ok: false, error: error.message || 'Failed to create setlist.' };
    }
}

async function renameSetlist(oldLabel, rawNewName)
{
    const supabaseClient = window.getSupabaseClient();
    const orgId = window.activeOrganizationId || localStorage.getItem('activeOrganizationId');
    if (!supabaseClient || !orgId)
    {
        return { ok: false, error: 'Please select a church first.' };
    }

    const cleanName = String(rawNewName || '').trim().replace(/\s+/g, ' ');
    if (!cleanName)
    {
        return { ok: false, error: 'Please enter a setlist name.' };
    }
    if (cleanName.length > 60)
    {
        return { ok: false, error: 'Setlist name must be 60 characters or fewer.' };
    }

    if (cleanName === oldLabel || cleanName === formatSetlistName(oldLabel))
    {
        return { ok: true, label: oldLabel, unchanged: true };
    }

    const lower = cleanName.toLowerCase();
    const hasCollision = allSetlists.some(s =>
        s.label !== oldLabel &&
        (s.label.toLowerCase() === lower || formatSetlistName(s.label).toLowerCase() === lower)
    );
    if (hasCollision)
    {
        return { ok: false, error: `A setlist named "${cleanName}" already exists.` };
    }

    try
    {
        const { data, error } = await supabaseClient
            .from('setlists')
            .update({ label: cleanName })
            .eq('organization_id', orgId)
            .eq('label', oldLabel)
            .select();

        if (error) throw error;

        if (!data || data.length === 0)
        {
            if (oldLabel === DEFAULT_SETLIST_LABEL)
            {
                const { error: upsertError } = await supabaseClient.from('setlists').upsert({
                    organization_id: orgId,
                    label: cleanName,
                    songs: currentSetlist
                }, { onConflict: 'organization_id, label' });
                if (upsertError) throw upsertError;
            } else
            {
                return { ok: false, error: 'Could not rename setlist. Please verify your permissions.' };
            }
        }

        const updatedRows = allSetlists.map(s =>
            s.label === oldLabel ? { label: cleanName, songs: s.songs } : s
        );
        allSetlists = normalizeSetlistsList(updatedRows);
        activeSetlistLabel = cleanName;
        persistSetlistsCache(orgId);

        renderDashboardSetlistTabs();
        renderModalSetlistSelector();
        updateTableOneWithSetlist();
        return { ok: true, label: cleanName };
    } catch (error)
    {
        console.error('Error renaming setlist:', error);
        return { ok: false, error: error.message || 'Failed to rename setlist.' };
    }
}

async function deleteSetlist(label)
{
    if (!label || label === DEFAULT_SETLIST_LABEL)
    {
        return { ok: false, error: 'The default "This Weekend" setlist cannot be deleted.' };
    }
    if (allSetlists.length <= 1)
    {
        return { ok: false, error: 'You cannot delete your only setlist.' };
    }

    const supabaseClient = window.getSupabaseClient();
    const orgId = window.activeOrganizationId || localStorage.getItem('activeOrganizationId');
    if (!supabaseClient || !orgId)
    {
        return { ok: false, error: 'Please select a church first.' };
    }

    try
    {
        const { data, error } = await supabaseClient
            .from('setlists')
            .delete()
            .eq('organization_id', orgId)
            .eq('label', label)
            .select();

        if (error) throw error;
        if (!data || data.length === 0)
        {
            return {
                ok: false,
                error: 'Could not delete setlist. Run supabase/multi_setlist_rls.sql in Supabase to enable setlist deletion.'
            };
        }

        allSetlists = allSetlists.filter(s => s.label !== label);
        if (allSetlists.length === 0)
        {
            allSetlists = [{ label: DEFAULT_SETLIST_LABEL, songs: [] }];
        }
        selectSetlist(allSetlists[0].label, { fromModal: true });
        return { ok: true };
    } catch (error)
    {
        console.error('Error deleting setlist:', error);
        return { ok: false, error: error.message || 'Failed to delete setlist.' };
    }
}

function renderDashboardSetlistTabs()
{
    const tabsEl = document.getElementById('dashboard-setlist-tabs');
    if (!tabsEl) return;

    tabsEl.textContent = '';

    if (!Array.isArray(allSetlists) || allSetlists.length <= 1)
    {
        tabsEl.style.display = 'none';
        return;
    }

    tabsEl.style.display = 'flex';
    allSetlists.forEach(s =>
    {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'setlist-tab-btn' + (s.label === activeSetlistLabel ? ' active' : '');
        btn.dataset.setlistLabel = s.label;
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', s.label === activeSetlistLabel ? 'true' : 'false');
        btn.textContent = formatSetlistName(s.label);
        tabsEl.appendChild(btn);
    });
}

function renderModalSetlistSelector()
{
    const dropdown = document.getElementById('setlist-selector-dropdown');
    const deleteBtn = document.getElementById('delete-setlist-btn');

    if (dropdown)
    {
        dropdown.textContent = '';
        allSetlists.forEach(s =>
        {
            const opt = document.createElement('option');
            opt.value = s.label;
            opt.textContent = formatSetlistName(s.label);
            if (s.label === activeSetlistLabel) opt.selected = true;
            dropdown.appendChild(opt);
        });
    }

    if (deleteBtn)
    {
        deleteBtn.style.display = (activeSetlistLabel !== DEFAULT_SETLIST_LABEL && allSetlists.length > 1)
            ? 'inline-flex'
            : 'none';
    }
}

function updateTableOneWithSetlist()
{
    const tableOneBody = document.querySelector('#tableone tbody');
    const captionEl = document.getElementById('tableone-caption');
    if (captionEl)
    {
        captionEl.textContent = `SONG LIST (${formatSetlistName(activeSetlistLabel)})`;
    }
    if (!tableOneBody) return;
    tableOneBody.innerHTML = '';
    const orgId = window.activeOrganizationId || localStorage.getItem('activeOrganizationId');
    if (!Array.isArray(currentSetlist) || currentSetlist.length === 0)
    {
        const row = tableOneBody.insertRow();
        const cell = row.insertCell();
        cell.colSpan = 3;
        cell.className = 'text-center';
        cell.textContent = orgId
            ? `No songs in "${formatSetlistName(activeSetlistLabel)}" yet.`
            : 'Please select a church to view the setlist.';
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
    renderDashboardSetlistTabs,
    renderModalSetlistSelector,
    addSongToSetlist,
    selectSetlist,
    createSetlist,
    renameSetlist,
    deleteSetlist,
    formatSetlistName,
    hasUnsavedChanges,
    getActiveSetlistLabel: () => activeSetlistLabel,
    getAllSetlists: () => allSetlists,
    getCurrentSetlist: () => currentSetlist,
    setCurrentSetlist: (newSetlist) => { currentSetlist = newSetlist; },
    initSetlistEdit: () => { tempSetlist = JSON.parse(JSON.stringify(currentSetlist)); },
    getTempSetlist: () => tempSetlist,
    setTempSetlist: (newSetlist) => { tempSetlist = newSetlist; },
    getSongCacheKey,
    readSongCache,
    OFFLINE_CACHE_TTL_MS,
    DEFAULT_SETLIST_LABEL
};
