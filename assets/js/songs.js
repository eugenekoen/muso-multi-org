/**
 * Songs Module
 * Handles song CRUD operations and song database management
 */

let allSongsData = [];
const onlineSearchResults = new Map();

function canEditSongs()
{
    return Boolean(window.authModule && window.authModule.canEditActiveOrg && window.authModule.canEditActiveOrg());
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

async function populateSongDatabaseTable(organizationId)
{
    const supabaseClient = window.getSupabaseClient();
    const tableTwoBody = document.querySelector('#tabletwo tbody');

    if (!supabaseClient || !tableTwoBody) return;
    tableTwoBody.innerHTML = '<tr><td colspan="3" class="text-center">Loading song database...</td></tr>';

    // If no organization is selected, show a message and stop.
    if (!organizationId)
    {
        tableTwoBody.innerHTML = '<tr><td colspan="3" class="text-center">Please select a church to view songs.</td></tr>';
        allSongsData = [];
        // Ensure Edit header is hidden if we are logged out / no org selected
        const editHeader = document.querySelector('#tabletwo thead .edit-col');
        if (editHeader) editHeader.style.display = 'none';
        return;
    }

    // --- INSTANT CACHE LOAD ---
    const cacheKey = `cachedSongs_${organizationId}`;
    const cachedData = localStorage.getItem(cacheKey);
    if (cachedData)
    {
        try
        {
            console.log("Loading songs from cache...");
            allSongsData = JSON.parse(cachedData);
            renderSongTable(); // Render immediately
        } catch (e) { console.warn("Invalid cached songs", e); }
    } else
    {
        tableTwoBody.innerHTML = '<tr><td colspan="3" class="text-center">Loading song database...</td></tr>';
    }

    if (!navigator.onLine)
    {
        return;
    }

    try
    {
        // Add timeout to prevent hanging "Loading..."
        const abortController = new AbortController();
        const timeoutId = setTimeout(() => abortController.abort(), 3000);

        const { data, error } = await supabaseClient.from('songs')
            .select('song_identifier, display_name')
            .eq('organization_id', organizationId)
            .order('display_name', { ascending: true })
            .abortSignal(abortController.signal);

        clearTimeout(timeoutId);

        if (error) throw error;

        // Update Cache
        allSongsData = data.map(song => ({ identifier: song.song_identifier, displayName: song.display_name }));
        safeSetItem(cacheKey, JSON.stringify(allSongsData));

        renderSongTable(); // Re-render with fresh data

    } catch (error)
    {
        // Silence AbortError (Timeouts) if we have data
        // Check both name and message to be safe
        const isAbort = error.name === 'AbortError' || (error.message && typeof error.message === 'string' && error.message.includes('AbortError'));

        if (isAbort)
        {
            console.warn('Song fetch timed out. Keeping cached data.');
        } else
        {
            console.error('Error loading song database:', error);
        }

        // Only show error in UI if we have NO data. If we have cache, keep showing it.
        if (allSongsData.length === 0)
        {
            const msg = error.name === 'AbortError' ? 'Network timeout. Please refresh.' : 'Error loading songs.';
            tableTwoBody.innerHTML = `<tr><td colspan="3" class="text-center" style="color: red;">${msg}</td></tr>`;
        }
    }
}

function renderSongTable()
{
    const tableTwoBody = document.querySelector('#tabletwo tbody');
    if (!tableTwoBody) return;

    tableTwoBody.innerHTML = '';
    if (allSongsData.length === 0)
    {
        tableTwoBody.innerHTML = '<tr><td colspan="3" class="text-center">No songs found in the database.</td></tr>';
        return;
    }
    const canEdit = canEditSongs();

    // Toggle Header Visibility
    const editHeader = document.querySelector('#tabletwo thead .edit-col');
    if (editHeader)
    {
        editHeader.style.display = canEdit ? '' : 'none';
    }

    allSongsData.forEach(song =>
    {
        const row = tableTwoBody.insertRow();

        const titleCell = row.insertCell();
        const titleLink = document.createElement('a');
        titleLink.href = '#';
        titleLink.className = 'song-title-link';
        titleLink.dataset.songIdentifier = song.identifier || '';
        titleLink.dataset.contentType = 'chords';
        titleLink.textContent = song.displayName || '';
        titleCell.appendChild(titleLink);

        const editCell = row.insertCell();
        editCell.className = 'edit-col text-center';
        if (!canEdit) editCell.style.display = 'none';
        const editLink = document.createElement('a');
        editLink.href = '#';
        editLink.className = 'edit-btn';
        editLink.dataset.songIdentifier = song.identifier || '';
        editLink.dataset.displayName = song.displayName || '';
        editLink.textContent = 'Edit';
        editCell.appendChild(editLink);

        const chordsCell = row.insertCell();
        chordsCell.className = 'text-center';
        const chordsLink = document.createElement('a');
        chordsLink.href = '#';
        chordsLink.dataset.songIdentifier = song.identifier || '';
        chordsLink.dataset.contentType = 'chords';
        chordsLink.title = 'Chords';
        const musicIcon = document.createElement('i');
        musicIcon.className = 'fa-solid fa-music';
        chordsLink.appendChild(musicIcon);
        chordsCell.appendChild(chordsLink);
    });

    // Re-apply search filter if user has text in the search input
    const searchInput = document.getElementById('myInput');
    if (searchInput && searchInput.value && typeof window.myFunction === 'function')
    {
        window.myFunction();
    }
}

async function openEditModal(songIdentifier, displayName)
{
    const supabaseClient = window.getSupabaseClient();
    const editSongModal = document.getElementById('edit-song-modal');
    const editSongMsg = document.getElementById('edit-song-msg');
    const editSongTitle = document.getElementById('edit-song-title');
    const editSongTextarea = document.getElementById('edit-song-textarea');
    const editSongLyricsTextarea = document.getElementById('edit-song-lyrics-textarea');
    const saveSongBtn = document.getElementById('save-song-btn');
    const deleteSongBtn = document.getElementById('delete-song-btn');

    editSongMsg.textContent = '';
    editSongTitle.textContent = `Edit Song: ${displayName}`;
    editSongTextarea.value = 'Loading...';
    editSongLyricsTextarea.value = 'Loading...';
    const editSongShared = document.getElementById('edit-song-shared');
    editSongShared.value = 'false';
    editSongModal.style.display = 'block';
    saveSongBtn.dataset.songIdentifier = songIdentifier;

    const editSongDisplayName = document.getElementById('edit-song-display-name');
    if (editSongDisplayName)
    {
        editSongDisplayName.value = displayName;
    }

    // Reset dynamic line-length hints
    ['edit-chords-line-hint', 'edit-lyrics-line-hint'].forEach(id =>
    {
        const hint = document.getElementById(id);
        if (hint)
        {
            hint.textContent = '';
            hint.classList.remove('over-limit');
        }
    });

    // Reset delete button state and visibility based on role
    if (deleteSongBtn)
    {
        if (canEditSongs())
        {
            deleteSongBtn.style.display = 'inline-block';
            deleteSongBtn.disabled = false;
            deleteSongBtn.textContent = 'Delete Song';
        } else
        {
            deleteSongBtn.style.display = 'none';
        }
    }

    try
    {
        const orgId = window.activeOrganizationId || localStorage.getItem('activeOrganizationId');
        const { data, error } = await supabaseClient
            .from('songs')
            .select('display_name, chords_content, lyrics_content, is_shared')
            .eq('song_identifier', songIdentifier)
            .eq('organization_id', orgId)
            .single();
        if (error) throw error;
        if (data.display_name)
        {
            editSongTitle.textContent = `Edit Song: ${data.display_name}`;
            if (editSongDisplayName) editSongDisplayName.value = data.display_name;
        }
        editSongTextarea.value = data.chords_content || '';
        editSongLyricsTextarea.value = data.lyrics_content || '';
        if (editSongShared) editSongShared.value = String(data.is_shared || false);
    } catch (error)
    {
        const orgId = window.activeOrganizationId || localStorage.getItem('activeOrganizationId');
        const cached = window.setlistModule ? window.setlistModule.readSongCache(orgId, songIdentifier) : null;
        if (cached)
        {
            editSongTextarea.value = cached.chordsContent || '';
            editSongLyricsTextarea.value = cached.lyricsContent || '';
            if (cached.displayName && editSongDisplayName)
            {
                editSongDisplayName.value = cached.displayName;
            }
        } else
        {
            editSongTextarea.value = 'Error loading song content.';
            editSongLyricsTextarea.value = 'Error loading lyrics content.';
        }
        console.error('Error fetching song for edit:', error);
    }
}

async function saveSongChanges()
{
    const supabaseClient = window.getSupabaseClient();
    const saveSongBtn = document.getElementById('save-song-btn');
    const editSongModal = document.getElementById('edit-song-modal');
    const editSongMsg = document.getElementById('edit-song-msg');
    const editSongTextarea = document.getElementById('edit-song-textarea');
    const editSongLyricsTextarea = document.getElementById('edit-song-lyrics-textarea');
    const editSongDisplayName = document.getElementById('edit-song-display-name');

    const songIdentifier = saveSongBtn.dataset.songIdentifier;
    const newDisplayName = editSongDisplayName ? editSongDisplayName.value.trim() : '';
    const newChordsContent = editSongTextarea.value;
    const newLyricsContent = editSongLyricsTextarea.value;
    const editSongShared = document.getElementById('edit-song-shared');
    const isShared = editSongShared ? editSongShared.value === 'true' : false;
    const orgId = window.activeOrganizationId || localStorage.getItem('activeOrganizationId');

    if (!songIdentifier) { alert('Error: No song identifier found.'); return; }
    if (!newDisplayName) { alert('Error: Song Title cannot be empty.'); return; }

    saveSongBtn.disabled = true;
    saveSongBtn.textContent = 'Saving...';
    try
    {
        const { data: updatedRows, error } = await supabaseClient.from('songs').update({
            display_name: newDisplayName,
            chords_content: newChordsContent,
            lyrics_content: newLyricsContent,
            is_shared: isShared
        })
            .eq('song_identifier', songIdentifier)
            .eq('organization_id', orgId)
            .select();
        if (error) throw error;
        if (!updatedRows || updatedRows.length === 0)
        {
            throw new Error("Could not update song in database. Please verify your permissions.");
        }

        editSongMsg.textContent = 'Saved successfully!';
        editSongMsg.style.color = 'green';

        // Update offline cache for the edited song immediately
        const TTL = (window.setlistModule && window.setlistModule.OFFLINE_CACHE_TTL_MS) || (5 * 60 * 60 * 1000);
        const cacheKey = window.setlistModule
            ? window.setlistModule.getSongCacheKey(orgId, songIdentifier)
            : `cachedSong_${orgId}_${songIdentifier}`;
        const now = Date.now();
        const cachePayload = {
            songIdentifier: songIdentifier,
            displayName: newDisplayName,
            chordsContent: newChordsContent,
            lyricsContent: newLyricsContent,
            cachedAt: now,
            expiresAt: now + TTL
        };

        if (orgId)
        {
            safeSetItem(cacheKey, JSON.stringify(cachePayload));
            console.log('Offline cache updated for song:', songIdentifier);

            // Also update local allSongsData cache immediately
            allSongsData.forEach(s =>
            {
                if (s.identifier === songIdentifier)
                {
                    s.displayName = newDisplayName;
                }
            });
            safeSetItem(`cachedSongs_${orgId}`, JSON.stringify(allSongsData));
            renderSongTable();
        }

        // If this song is on any setlist, keep display names and offline cache synced
        if (window.setlistModule && orgId)
        {
            const currentSetlist = window.setlistModule.getCurrentSetlist();
            const isOnSetlist = Array.isArray(currentSetlist) && currentSetlist.some(item => item && item.songName === songIdentifier);
            const allSetlists = window.setlistModule.getAllSetlists ? window.setlistModule.getAllSetlists() : [];
            const isOnAnyOtherSetlist = allSetlists.some(s =>
                s && s.label !== (window.setlistModule.getActiveSetlistLabel && window.setlistModule.getActiveSetlistLabel()) &&
                Array.isArray(s.songs) && s.songs.some(item => item && item.songName === songIdentifier)
            );
            if (isOnSetlist)
            {
                // Update display name in the active setlist itself
                currentSetlist.forEach(item =>
                {
                    if (item && item.songName === songIdentifier)
                    {
                        item.displayName = newDisplayName;
                    }
                });
                window.setlistModule.setCurrentSetlist(currentSetlist);
                window.setlistModule.initSetlistEdit();

                // Save updated setlist (updates database, setlist cache, and prefetches setlist songs)
                await window.setlistModule.saveSetlistToSupabase();

                // Explicitly ensure the edited song's offline cache has the newly saved content
                safeSetItem(cacheKey, JSON.stringify(cachePayload));

                // Refresh setlist table to update cached badges and display name
                window.setlistModule.updateTableOneWithSetlist();
            } else if (isOnAnyOtherSetlist && window.setlistModule.prefetchSetlistSongs)
            {
                await window.setlistModule.prefetchSetlistSongs(orgId);
            }
        }

        // Refresh song table from Supabase to show new display name in sorted order
        populateSongDatabaseTable(orgId);

        setTimeout(() => { editSongModal.style.display = 'none'; }, 1500);
    } catch (error)
    {
        editSongMsg.style.color = 'red';
        editSongMsg.textContent = `Error: ${error.message}`;
    } finally
    {
        saveSongBtn.disabled = false;
        saveSongBtn.textContent = 'Save Changes';
    }
}

async function deleteSong()
{
    const supabaseClient = window.getSupabaseClient();
    const saveSongBtn = document.getElementById('save-song-btn');
    const deleteSongBtn = document.getElementById('delete-song-btn');
    const editSongTitle = document.getElementById('edit-song-title');
    const editSongModal = document.getElementById('edit-song-modal');
    const editSongMsg = document.getElementById('edit-song-msg');

    // Security check
    if (!canEditSongs())
    {
        alert('You do not have permission to delete songs.');
        return;
    }

    const songIdentifier = saveSongBtn.dataset.songIdentifier;
    if (!songIdentifier) { alert('Error: No song identifier found.'); return; }

    const displayName = editSongTitle.textContent.replace('Edit Song: ', '');
    if (!confirm(`Are you sure you want to permanently delete "${displayName}"? This action cannot be undone.`))
    {
        return;
    }

    deleteSongBtn.disabled = true;
    deleteSongBtn.textContent = 'Deleting...';

    try
    {
        const orgId = window.activeOrganizationId || localStorage.getItem('activeOrganizationId');
        // Use .select() to ensure we get confirmation that a row was actually deleted
        const { data, error } = await supabaseClient
            .from('songs')
            .delete()
            .eq('song_identifier', songIdentifier)
            .eq('organization_id', orgId)
            .select();
        if (error) throw error;

        if (!data || data.length === 0)
        {
            throw new Error("Could not delete song. You may not have permission.");
        }

        editSongMsg.textContent = 'Song deleted successfully!';
        editSongMsg.style.color = 'green';

        // Clear offline cache for the deleted song
        if (orgId)
        {
            const cacheKey = `cachedSong_${orgId}_${songIdentifier}`;
            localStorage.removeItem(cacheKey);
            console.log('Offline cache removed for deleted song:', songIdentifier);
        }

        setTimeout(() =>
        {
            editSongModal.style.display = 'none';
            // Refresh both songs and setlist
            populateSongDatabaseTable(orgId);
            if (window.setlistModule)
            {
                window.setlistModule.loadSetlistFromSupabase(orgId);
            }
        }, 1000);
    } catch (error)
    {
        editSongMsg.style.color = 'red';
        editSongMsg.textContent = `Error deleting song: ${error.message}`;
        deleteSongBtn.disabled = false;
        deleteSongBtn.textContent = 'Delete Song';
    }
}

async function openAddSongModal(organizationId)
{
    const addSongModal = document.getElementById('add-song-modal');
    const addSongErrorMsg = document.getElementById('add-song-error-msg');
    const newSongDisplayNameInput = document.getElementById('new-song-display-name');
    const newSongIdentifierInput = document.getElementById('new-song-identifier');

    if (!organizationId)
    {
        alert("Please select a church before adding a new song.");
        return;
    }

    const newSongChordsTextarea = document.getElementById('new-song-chords');
    const newSongLyricsTextarea = document.getElementById('new-song-lyrics');
    const SONG_TEMPLATE = `[KEY]
SONG NAME
=========
================================================
PASTE SONG HERE (with 2 spacings on left)
================================================`;

    addSongErrorMsg.textContent = '';
    newSongDisplayNameInput.value = '';
    newSongIdentifierInput.value = '';
    newSongIdentifierInput.dataset.manualEdit = 'false';
    newSongChordsTextarea.value = SONG_TEMPLATE;
    newSongLyricsTextarea.value = '';
    ['add-chords-line-hint', 'add-lyrics-line-hint'].forEach(id =>
    {
        const hint = document.getElementById(id);
        if (hint)
        {
            hint.textContent = '';
            hint.classList.remove('over-limit');
        }
    });
    const newSongShared = document.getElementById('new-song-shared');
    if (newSongShared) newSongShared.value = 'false';
    addSongModal.style.display = 'block';
    newSongDisplayNameInput.focus();
}

async function saveNewSong(organizationId)
{
    const supabaseClient = window.getSupabaseClient();
    const newSongDisplayNameInput = document.getElementById('new-song-display-name');
    const newSongIdentifierInput = document.getElementById('new-song-identifier');
    const newSongChordsTextarea = document.getElementById('new-song-chords');
    const newSongLyricsTextarea = document.getElementById('new-song-lyrics');
    const addSongErrorMsg = document.getElementById('add-song-error-msg');
    const saveNewSongBtn = document.getElementById('save-new-song-btn');
    const addSongModal = document.getElementById('add-song-modal');

    if (!organizationId)
    {
        addSongErrorMsg.textContent = 'Cannot save song: No active church selected.';
        return;
    }

    const displayName = newSongDisplayNameInput.value.trim();
    const identifier = newSongIdentifierInput.value.trim().toLowerCase();
    const chordsContent = newSongChordsTextarea.value;
    const lyricsContent = newSongLyricsTextarea.value;
    const newSongShared = document.getElementById('new-song-shared');
    const isShared = newSongShared ? newSongShared.value === 'true' : false;

    if (!displayName || !identifier)
    {
        addSongErrorMsg.textContent = 'Song Title and Identifier are required.';
        return;
    }
    if (!/^[a-z0-9-]+$/.test(identifier))
    {
        addSongErrorMsg.textContent = 'Identifier can only contain lowercase letters, numbers, and hyphens.';
        return;
    }
    saveNewSongBtn.disabled = true;
    saveNewSongBtn.textContent = 'Saving...';
    addSongErrorMsg.textContent = '';
    try
    {
        const { error } = await supabaseClient.from('songs').insert([{
            organization_id: organizationId,
            song_identifier: identifier,
            display_name: displayName,
            chords_content: chordsContent,
            lyrics_content: lyricsContent,
            is_shared: isShared
        }]);
        if (error)
        {
            if (error.code === '23505') { throw new Error(`Identifier '${identifier}' is already taken.`); }
            throw error;
        }
        addSongModal.style.display = 'none';
        await populateSongDatabaseTable(organizationId);
    } catch (error)
    {
        addSongErrorMsg.textContent = `Error: ${error.message}`;
    } finally
    {
        saveNewSongBtn.disabled = false;
        saveNewSongBtn.textContent = 'Save New Song';
    }
}



function getOnlineSearchResult(resultId)
{
    return onlineSearchResults.get(resultId) || null;
}

function previewOnlineSong(resultId)
{
    const song = getOnlineSearchResult(resultId);
    const panel = document.getElementById('online-song-preview-panel');
    const titleEl = document.getElementById('online-preview-title');
    const contentEl = document.getElementById('online-preview-content');

    if (!song || !panel || !titleEl || !contentEl) return;

    // Remove any previously rendered transpose bar directly preceding contentEl
    const prevSibling = contentEl.previousElementSibling;
    if (prevSibling && prevSibling.classList.contains('transpose-keys'))
    {
        prevSibling.remove();
    }

    titleEl.textContent = song.display_name || 'Song Preview';
    panel.style.display = 'block';

    const hasChords = !!(song.chords_content && song.chords_content.trim());
    const rawContent = hasChords ? song.chords_content : (song.lyrics_content || '');

    if (hasChords && window.musoTransposer && typeof window.musoTransposer.init === 'function')
    {
        let startKey = 'C';
        let displayText = rawContent;
        if (typeof window.musoTransposer.detectSongKey === 'function')
        {
            const detectedInfo = window.musoTransposer.detectSongKey(rawContent);
            if (detectedInfo && detectedInfo.detected)
            {
                startKey = detectedInfo.key || 'C';
                const lines = rawContent.split(/\r?\n/);
                displayText = lines.slice(detectedInfo.contentStartIndex).join('\n');
            }
        }
        contentEl.textContent = displayText;
        window.musoTransposer.init(contentEl, { key: startKey });
    } else
    {
        contentEl.textContent = rawContent || 'No chart content available for this song.';
    }

    try
    {
        panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (_) { }
}

async function searchOnlineSongs(query, currentOrgId)
{
    const supabaseClient = window.getSupabaseClient();
    const resultsTableBody = document.querySelector('#online-search-results-table tbody');
    if (!supabaseClient || !resultsTableBody) return;

    onlineSearchResults.clear();

    const previewPanel = document.getElementById('online-song-preview-panel');
    if (previewPanel) previewPanel.style.display = 'none';

    if (!query || query.length < 2)
    {
        resultsTableBody.innerHTML = '<tr><td colspan="3" class="text-center">Type at least 2 characters to search...</td></tr>';
        return;
    }

    resultsTableBody.innerHTML = '<tr><td colspan="3" class="text-center">Searching...</td></tr>';

    try
    {
        // Search shared songs across all organizations except current
        const { data, error } = await supabaseClient
            .from('songs')
            .select('song_identifier, display_name, chords_content, lyrics_content, is_shared')
            .eq('is_shared', true)
            .neq('organization_id', currentOrgId)
            .ilike('display_name', `%${query}%`)
            .order('display_name', { ascending: true });

        if (error) throw error;

        if (!data || data.length === 0)
        {
            resultsTableBody.innerHTML = '<tr><td colspan="3" class="text-center">No shared songs found.</td></tr>';
            return;
        }

        resultsTableBody.innerHTML = '';
        data.forEach((song, index) =>
        {
            const resultId = `res-${index}`;
            onlineSearchResults.set(resultId, song);

            const row = resultsTableBody.insertRow();

            const nameCell = row.insertCell();
            nameCell.textContent = song.display_name || '';

            const versionCell = row.insertCell();
            versionCell.className = 'text-center';
            versionCell.textContent = `Version ${index + 1}`;

            const actionCell = row.insertCell();
            actionCell.className = 'text-center';
            actionCell.style.display = 'flex';
            actionCell.style.gap = '6px';
            actionCell.style.justifyContent = 'center';
            actionCell.style.flexWrap = 'wrap';

            const previewBtn = document.createElement('button');
            previewBtn.type = 'button';
            previewBtn.className = 'preview-song-btn modal-btn btn-secondary';
            previewBtn.style.padding = '5px 10px';
            previewBtn.style.fontSize = '12px';
            previewBtn.dataset.resultId = resultId;
            previewBtn.textContent = 'Preview';

            const importBtn = document.createElement('button');
            importBtn.type = 'button';
            importBtn.className = 'import-song-btn modal-btn';
            importBtn.style.padding = '5px 10px';
            importBtn.style.fontSize = '12px';
            importBtn.dataset.resultId = resultId;
            importBtn.textContent = 'Add to my Database';

            actionCell.appendChild(previewBtn);
            actionCell.appendChild(importBtn);
        });

    } catch (error)
    {
        console.error('Error searching online songs:', error);
        resultsTableBody.innerHTML = '<tr><td colspan="3" class="text-center" style="color: red;">Error performing search.</td></tr>';
    }
}

async function importSongFromOnline(song, organizationId)
{
    const supabaseClient = window.getSupabaseClient();
    const onlineSearchMsg = document.getElementById('online-search-msg');

    if (!organizationId)
    {
        alert("Please select a church before importing.");
        return;
    }

    try
    {
        // 1. Determine a unique name/identifier for the local database
        let baseDisplayName = song.display_name || 'Untitled Song';
        let baseIdentifier = song.song_identifier || (window.slugifySongTitle ? window.slugifySongTitle(baseDisplayName) : 'song');

        // Remove existing version suffix if any (though usually we add it)
        baseDisplayName = baseDisplayName.replace(/\s- v\d+$/, '');

        // Check if a song with this identifier already exists in local DB
        const { data: existingSongs, error: checkError } = await supabaseClient
            .from('songs')
            .select('song_identifier')
            .eq('organization_id', organizationId)
            .ilike('song_identifier', `${baseIdentifier}%`);

        if (checkError) throw checkError;

        const existingSet = new Set(
            (existingSongs || [])
                .map(s => (s.song_identifier || '').toLowerCase())
                .filter(Boolean)
        );

        let finalDisplayName = baseDisplayName;
        let finalIdentifier = baseIdentifier;

        if (existingSet.has(baseIdentifier.toLowerCase()))
        {
            let v = 2;
            while (existingSet.has(`${baseIdentifier}-v${v}`.toLowerCase()))
            {
                v++;
            }
            finalDisplayName = `${baseDisplayName} - v${v}`;
            finalIdentifier = `${baseIdentifier}-v${v}`;
        }

        // 2. Insert into local organization
        const { error: insertError } = await supabaseClient.from('songs').insert([{
            organization_id: organizationId,
            song_identifier: finalIdentifier,
            display_name: finalDisplayName,
            chords_content: song.chords_content,
            lyrics_content: song.lyrics_content,
            is_shared: false // Reset sharing for the local copy by default
        }]);

        if (insertError) throw insertError;

        if (onlineSearchMsg)
        {
            onlineSearchMsg.textContent = `"${finalDisplayName}" added to your database!`;
            onlineSearchMsg.style.color = 'green';
        }

        // Refresh song table
        await populateSongDatabaseTable(organizationId);

    } catch (error)
    {
        console.error('Error importing song:', error);
        if (onlineSearchMsg)
        {
            onlineSearchMsg.textContent = `Error: ${error.message}`;
            onlineSearchMsg.style.color = 'red';
        }
    }
}

// Export functions
window.songsModule = {
    populateSongDatabaseTable,
    openEditModal,
    saveSongChanges,
    deleteSong,
    openAddSongModal,
    saveNewSong,
    searchOnlineSongs,
    importSongFromOnline,
    getOnlineSearchResult,
    previewOnlineSong,
    getAllSongsData: () => allSongsData
};
