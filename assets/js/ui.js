/**
 * UI Module
 * Handles modal interactions, keyboard navigation, and accessibility
 */

// Debounce search
let searchTimeout;
window.myFunction = function ()
{
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() =>
    {
        var input, filter, table, tr, td, i, txtValue;
        input = document.getElementById("myInput");
        filter = input.value.toUpperCase();
        table = document.getElementById("tabletwo");
        tr = table.getElementsByTagName("tr");
        for (i = 0; i < tr.length; i++)
        {
            td = tr[i].getElementsByTagName("td")[0];
            if (td)
            {
                txtValue = td.textContent || td.innerText;
                tr[i].style.display = txtValue.toUpperCase().indexOf(filter) > -1 ? "" : "none";
            }
        }
    }, 300); // 300ms debounce delay
};

// Keyboard navigation - Close modals with Escape
function setupKeyboardNavigation()
{
    document.addEventListener('keydown', (e) =>
    {
        if (e.key === 'Escape')
        {
            document.querySelectorAll('.modal').forEach(m =>
            {
                if (m.style.display === 'block' || m.style.display === 'flex')
                {
                    m.style.display = 'none';
                }
            });
        }
    });
}

// Handle delegated click for song links
function setupSongLinkHandlers()
{
    document.body.addEventListener('click', (event) =>
    {
        const songLink = event.target.closest('a[data-song-identifier]');
        const editLink = event.target.closest('a.edit-btn');

        if (editLink && window.authModule?.canEditActiveOrg?.())
        {
            event.preventDefault();
            window.songsModule.openEditModal(editLink.dataset.songIdentifier, editLink.dataset.displayName);
        }
        else if (songLink)
        {
            event.preventDefault();
            handleSongClick(event, songLink);
        }
    });
}

async function handleSongClick(event, linkElement)
{
    event.preventDefault();
    const songIdentifier = linkElement.dataset.songIdentifier;
    const contentType = linkElement.dataset.contentType;
    if (!songIdentifier || !contentType) return;

    const orgId = window.activeOrganizationId || localStorage.getItem('activeOrganizationId');

    // Offline guard — allow any cached song regardless of 5-hour TTL
    if (!navigator.onLine && window.setlistModule && orgId)
    {
        const cached = window.setlistModule.readSongCache(orgId, songIdentifier);
        const hasCachedContent = !!(cached && (cached.chordsContent || cached.lyricsContent));

        if (!hasCachedContent)
        {
            showConnectionToast('disconnected');
            alert('This song is not available offline. Only setlist songs are cached for offline use.');
            return;
        }
    }

    const templateURL = "./assets/master/template.html";
    let targetURL = `${templateURL}?song=${encodeURIComponent(songIdentifier)}&contentType=${encodeURIComponent(contentType)}&org=${encodeURIComponent(orgId || '')}`;

    if (contentType === 'lyrics')
    {
        targetURL += `&hideTranspose=true`;
    }
    else if (contentType === 'chords')
    {
        // Check if this song is in the setlist and get the target key
        const currentSetlist = window.setlistModule ? window.setlistModule.getCurrentSetlist() : [];
        const setlistItem = currentSetlist.find(item => item.songName === songIdentifier);
        if (setlistItem && setlistItem.key)
        {
            targetURL += `&targetKey=${encodeURIComponent(setlistItem.key)}`;
        }
    }

    window.location.href = targetURL;
}

// User Management Modal functions
async function populateUserManagementModal()
{
    const supabaseClient = window.getSupabaseClient();
    const userListTableBody = document.querySelector('#user-list-table tbody');
    const orgId = window.activeOrganizationId;
    const countBadge = document.getElementById('user-count-badge');

    function getInitials(name, email)
    {
        const source = (name || '').trim();
        if (source)
        {
            const parts = source.split(/\s+/).filter(Boolean);
            if (parts.length >= 2)
            {
                return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
            }
            return parts[0].slice(0, 2).toUpperCase();
        }
        const emailSrc = (email || '').trim();
        return emailSrc ? emailSrc[0].toUpperCase() : '?';
    }

    if (countBadge) countBadge.textContent = '';

    if (!orgId)
    {
        userListTableBody.innerHTML = '<tr><td colspan="3">No active organization.</td></tr>';
        return;
    }

    userListTableBody.innerHTML = '<tr><td colspan="3">Loading users...</td></tr>';
    try
    {
        // Step 1: Fetch members (IDs and roles)
        const { data: members, error: membersError } = await supabaseClient
            .from('organization_members')
            .select('user_id, role')
            .eq('organization_id', orgId);

        if (membersError) throw membersError;

        if (!members || members.length === 0)
        {
            if (countBadge) countBadge.textContent = '0 members';
            userListTableBody.innerHTML = '<tr><td colspan="3">No users found</td></tr>';
            return;
        }

        // Step 2: Fetch profiles for these users manually (Application-side Join)
        const userIds = members.map(m => m.user_id);
        const { data: profiles, error: profilesError } = await supabaseClient
            .from('profiles')
            .select('id, full_name, email')
            .in('id', userIds);

        if (profilesError) throw profilesError;

        // Create a lookup map
        const profileMap = {};
        if (profiles) profiles.forEach(p => { profileMap[p.id] = p; });

        userListTableBody.innerHTML = '';
        const { data: { user: currentUser } } = await supabaseClient.auth.getUser();
        const currentUserIsAdmin = Boolean(window.authModule?.canManageUsers?.());

        if (countBadge)
        {
            countBadge.textContent = members.length === 1 ? '1 member' : `${members.length} members`;
        }

        console.log(`UserMgmt: Found ${members.length} members. Admin: ${currentUserIsAdmin}`);

        // Prepare data for sorting
        const memberRows = members.map(member =>
        {
            const profile = profileMap[member.user_id] || { full_name: 'Unknown', email: 'Unknown' };
            let nameForSort = profile.full_name || profile.email || 'zzzz';
            return { member, profile, nameForSort: nameForSort.toLowerCase() };
        });

        // Sort alphabetically
        memberRows.sort((a, b) => a.nameForSort.localeCompare(b.nameForSort));

        memberRows.forEach(item =>
        {
            const { member, profile } = item;
            const isCurrentUser = member.user_id === currentUser?.id;
            const row = userListTableBody.insertRow();

            const nameCell = row.insertCell();
            nameCell.dataset.label = 'Name';

            const identityDiv = document.createElement('div');
            identityDiv.className = 'user-identity';

            const avatarSpan = document.createElement('span');
            avatarSpan.className = 'user-avatar';
            avatarSpan.setAttribute('aria-hidden', 'true');
            avatarSpan.textContent = getInitials(profile.full_name, profile.email);
            identityDiv.appendChild(avatarSpan);

            const metaDiv = document.createElement('div');
            metaDiv.className = 'user-meta';

            const nameLineDiv = document.createElement('div');
            nameLineDiv.className = 'user-name-line';

            const fullNameSpan = document.createElement('span');
            fullNameSpan.className = 'user-full-name';
            fullNameSpan.textContent = profile.full_name || profile.email || 'N/A';
            nameLineDiv.appendChild(fullNameSpan);

            if (isCurrentUser)
            {
                const youSpan = document.createElement('span');
                youSpan.className = 'user-you-badge';
                youSpan.textContent = 'You';
                nameLineDiv.appendChild(youSpan);
            }

            metaDiv.appendChild(nameLineDiv);

            if (profile.full_name && profile.email)
            {
                const emailHint = document.createElement('span');
                emailHint.className = 'user-email-hint';
                emailHint.textContent = profile.email;
                metaDiv.appendChild(emailHint);
            }

            identityDiv.appendChild(metaDiv);
            nameCell.appendChild(identityDiv);

            const roleCell = row.insertCell();
            roleCell.dataset.label = 'Role';
            const roleSelect = document.createElement('select');
            roleSelect.className = 'role-select';
            roleSelect.dataset.userId = member.user_id;
            roleSelect.setAttribute('aria-label', 'Role');
            if (isCurrentUser) roleSelect.disabled = true;

            const memberRoleLower = member.role ? member.role.toLowerCase() : '';
            const userOpt = document.createElement('option');
            userOpt.value = 'User';
            userOpt.textContent = 'User';
            if (memberRoleLower === 'user') userOpt.selected = true;
            const adminOpt = document.createElement('option');
            adminOpt.value = 'Admin';
            adminOpt.textContent = 'Admin';
            if (memberRoleLower === 'admin') adminOpt.selected = true;
            roleSelect.appendChild(userOpt);
            roleSelect.appendChild(adminOpt);
            roleCell.appendChild(roleSelect);

            const actionsCell = row.insertCell();
            actionsCell.dataset.label = 'Actions';
            if (isCurrentUser)
            {
                const naSpan = document.createElement('span');
                naSpan.className = 'user-self-tag';
                naSpan.textContent = 'Current account';
                actionsCell.appendChild(naSpan);
            } else if (currentUserIsAdmin)
            {
                const removeBtn = document.createElement('button');
                removeBtn.type = 'button';
                removeBtn.className = 'delete-user-btn';
                removeBtn.dataset.userId = member.user_id;
                removeBtn.setAttribute('aria-label', `Remove ${profile.full_name || profile.email || 'user'}`);
                const trashIcon = document.createElement('i');
                trashIcon.className = 'fa-solid fa-trash-can';
                trashIcon.setAttribute('aria-hidden', 'true');
                removeBtn.appendChild(trashIcon);
                removeBtn.appendChild(document.createTextNode(' Remove'));
                actionsCell.appendChild(removeBtn);
            } else
            {
                const dashSpan = document.createElement('span');
                dashSpan.className = 'user-self-tag';
                dashSpan.textContent = '—';
                actionsCell.appendChild(dashSpan);
            }
        });

    } catch (error)
    {
        if (countBadge) countBadge.textContent = '';
        userListTableBody.innerHTML = '';
        const errRow = userListTableBody.insertRow();
        const errCell = errRow.insertCell();
        errCell.colSpan = 3;
        errCell.textContent = `Error loading users: ${error.message}`;
        console.error("Error fetching user list:", error);
    }
}

function setupOnlineSearchHandlers()
{
    const onlineSearchInput = document.getElementById('online-search-input');
    const onlineSearchModal = document.getElementById('search-online-modal');
    const resultsTable = document.getElementById('online-search-results-table');

    if (!onlineSearchInput || !onlineSearchModal || !resultsTable) return;

    let onlineSearchTimeout;
    onlineSearchInput.addEventListener('input', () =>
    {
        clearTimeout(onlineSearchTimeout);
        onlineSearchTimeout = setTimeout(() =>
        {
            const query = onlineSearchInput.value.trim();
            const currentOrgId = window.activeOrganizationId;
            window.songsModule.searchOnlineSongs(query, currentOrgId);
        }, 500);
    });

    resultsTable.addEventListener('click', async (event) =>
    {
        const previewBtn = event.target.closest('.preview-song-btn');
        if (previewBtn)
        {
            const resultId = previewBtn.dataset.resultId;
            if (resultId && window.songsModule && window.songsModule.previewOnlineSong)
            {
                window.songsModule.previewOnlineSong(resultId);
            }
            return;
        }

        const importBtn = event.target.closest('.import-song-btn');
        if (importBtn)
        {
            const resultId = importBtn.dataset.resultId;
            const songData = window.songsModule && window.songsModule.getOnlineSearchResult
                ? window.songsModule.getOnlineSearchResult(resultId)
                : null;
            if (!songData)
            {
                console.warn('Online search result not found for id:', resultId);
                return;
            }
            const currentOrgId = window.activeOrganizationId;
            importBtn.disabled = true;
            importBtn.textContent = 'Importing...';
            await window.songsModule.importSongFromOnline(songData, currentOrgId);
            importBtn.textContent = 'Added!';
        }
    });

    const closePreviewBtn = document.getElementById('close-online-preview-btn');
    if (closePreviewBtn)
    {
        closePreviewBtn.addEventListener('click', () =>
        {
            const panel = document.getElementById('online-song-preview-panel');
            if (panel) panel.style.display = 'none';
        });
    }

    // Close buttons
    const closeBtn = onlineSearchModal.querySelector('.close-search-online-modal-btn');
    if (closeBtn)
    {
        closeBtn.onclick = () =>
        {
            const panel = document.getElementById('online-song-preview-panel');
            if (panel) panel.style.display = 'none';
            onlineSearchModal.style.display = 'none';
        };
    }
}

let lastConnectionStatus = null;
let isConnectionCheckRunning = false;
let connectionCheckIntervalId = null;

function showConnectionToast(status)
{
    const existing = document.querySelector('.connection-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = `connection-toast ${status}`;
    toast.textContent = status === 'connected' ? 'Connected' : 'Disconnected';
    document.body.appendChild(toast);

    setTimeout(() => toast.classList.add('show'), 10);

    setTimeout(() =>
    {
        toast.classList.remove('show');
        setTimeout(() => toast.remove(), 300);
    }, 5000);
}

async function checkDatabaseConnectivity()
{
    const supabaseClient = window.getSupabaseClient && window.getSupabaseClient();
    if (!supabaseClient) return false;

    try
    {
        const abortController = new AbortController();
        const timeoutId = setTimeout(() => abortController.abort(), 3000);

        const { error } = await supabaseClient
            .from('organizations')
            .select('id', { count: 'exact', head: true })
            .limit(1)
            .abortSignal(abortController.signal);

        clearTimeout(timeoutId);
        return !error;
    } catch (e)
    {
        return false;
    }
}

async function updateConnectionStatus(forceToast = false, isInitial = false)
{
    if (isConnectionCheckRunning) return;
    isConnectionCheckRunning = true;

    let nextStatus = 'disconnected';
    if (navigator.onLine)
    {
        const dbOk = await checkDatabaseConnectivity();
        nextStatus = dbOk ? 'connected' : 'disconnected';
    }

    if (isInitial)
    {
        if (nextStatus === 'disconnected')
        {
            showConnectionToast(nextStatus);
        }
        lastConnectionStatus = nextStatus;
    } else if (forceToast || nextStatus !== lastConnectionStatus)
    {
        showConnectionToast(nextStatus);
        lastConnectionStatus = nextStatus;
    }

    isConnectionCheckRunning = false;
}

function setupConnectionStatusToast()
{
    if (connectionCheckIntervalId) return;

    updateConnectionStatus(false, true);

    window.addEventListener('online', () =>
    {
        updateConnectionStatus(true, false);
        const orgId = window.activeOrganizationId || localStorage.getItem('activeOrganizationId');
        if (orgId && window.setlistModule && window.setlistModule.prefetchSetlistSongs)
        {
            window.setlistModule.prefetchSetlistSongs(orgId);
        }
    });
    window.addEventListener('offline', () =>
    {
        updateConnectionStatus(true, false);
        if (window.setlistModule && window.setlistModule.updateTableOneWithSetlist)
        {
            window.setlistModule.updateTableOneWithSetlist();
        }
    });

    connectionCheckIntervalId = setInterval(() => updateConnectionStatus(false, false), 60000);
}

function showUserManagementMessage(message, isError = false)
{
    const userManagementMsg = document.getElementById('user-management-msg');
    userManagementMsg.textContent = message;
    userManagementMsg.style.color = isError ? 'red' : 'green';
    setTimeout(() => { userManagementMsg.textContent = ''; }, 4000);
}

function openLegalModal(tab = 'terms')
{
    console.log('[UI] openLegalModal called with tab:', tab);
    const modal = document.getElementById('legal-modal');
    if (!modal)
    {
        console.error('[UI] legal-modal element not found!');
        return;
    }
    console.log('[UI] Setting legal-modal display to block');
    modal.style.display = 'block';
    switchLegalTab(tab);
}

function switchLegalTab(tab)
{
    const tabTerms = document.getElementById('tab-terms');
    const tabPrivacy = document.getElementById('tab-privacy');
    const contentTerms = document.getElementById('content-terms');
    const contentPrivacy = document.getElementById('content-privacy');

    if (!tabTerms || !tabPrivacy) return;

    if (tab === 'terms')
    {
        tabTerms.classList.add('active');
        tabTerms.style.borderBottom = '3px solid #4CAF50';
        tabPrivacy.classList.remove('active');
        tabPrivacy.style.borderBottom = 'none';
        tabPrivacy.style.color = '#666';
        contentTerms.style.display = 'block';
        contentPrivacy.style.display = 'none';
    } else
    {
        tabPrivacy.classList.add('active');
        tabPrivacy.style.borderBottom = '3px solid #4CAF50';
        tabTerms.classList.remove('active');
        tabTerms.style.borderBottom = 'none';
        tabTerms.style.color = '#666';
        contentPrivacy.style.display = 'block';
        contentTerms.style.display = 'none';
    }
}

function setupLegalHandlers()
{
    // Use event delegation for better reliability - listen at document level
    document.addEventListener('click', (e) =>
    {
        const btn = e.target.closest('.open-legal-btn');
        if (!btn) return;

        e.preventDefault();
        e.stopPropagation();
        const tab = btn.textContent.toLowerCase().includes('privacy') ? 'privacy' : 'terms';
        openLegalModal(tab);
    }, true); // Use capture phase for better reliability

    // Close buttons - also using delegation
    document.addEventListener('click', (e) =>
    {
        const closeBtn = e.target.closest('.close-legal-modal-btn');
        if (!closeBtn) return;

        e.stopPropagation();
        const modal = document.getElementById('legal-modal');
        if (modal) modal.style.display = 'none';
    }, true);

    // Tab switching - use delegation
    document.addEventListener('click', (e) =>
    {
        if (e.target.id === 'tab-terms')
        {
            switchLegalTab('terms');
        }
        else if (e.target.id === 'tab-privacy')
        {
            switchLegalTab('privacy');
        }
    });

    console.log('[UI] Legal handlers setup complete');
}

// Export functions
window.uiModule = {
    setupKeyboardNavigation,
    setupSongLinkHandlers,
    setupOnlineSearchHandlers,
    setupConnectionStatusToast,
    handleSongClick,
    populateUserManagementModal,
    showUserManagementMessage,
    openLegalModal,
    setupLegalHandlers
};
