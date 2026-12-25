/**
 * Organization Module
 * Handles joining, switching, and managing church memberships.
 */

// This will hold the ID of the currently selected church
window.activeOrganizationId = null;
// This will hold the list of memberships for the current user
let userMemberships = [];

// Flag to prevent concurrent initializations
let isInitializing = false;
let lastInitializedUser = null;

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

/**
 * Fetches the user's memberships and determines the initial state.
 * This should be called after a user logs in or on page load if logged in.
 */
async function initializeOrganizationState(passedUser)
{
    // 1. Debounce / Singleton Check
    if (isInitializing)
    {
        console.log('Organization initialization already in progress, skipping...');
        return;
    }

    const supabaseClient = window.getSupabaseClient();
    let user = passedUser;

    // Use passedUser directly if provided (even if null). 
    // Only fetch if passedUser is strictly undefined (auto-init call).
    if (user === undefined)
    {
        const { data } = await supabaseClient.auth.getUser();
        user = data.user;
    }

    const churchNameDisplay = document.getElementById('textdiv');

    if (!user)
    {
        // No user, clear everything
        window.activeOrganizationId = null;
        localStorage.removeItem('activeOrganizationId'); // Clear persisted state
        userMemberships = [];
        if (churchNameDisplay) churchNameDisplay.textContent = 'The Praise and Worship App';
        // Reset nav brand to default
        if (window.updateNavBrand)
        {
            window.updateNavBrand(null);
        }
        window.songsModule.populateSongDatabaseTable(null);
        if (window.setlistModule && window.setlistModule.loadSetlistFromSupabase)
        {
            window.setlistModule.loadSetlistFromSupabase(null);
        }
        lastInitializedUser = null;
        return;
    }

    // prevent re-initialization for the same user if we already did it successfully
    // BUT we must allow it if we are doing a "hard refresh" or if the user explicitly requested it.
    // For now, we'll rely on isInitializing to stop race conditions.

    isInitializing = true;
    console.log('initializeOrganizationState called for user:', user.id);

    try
    {
        // 1. INSTANT CACHE LOAD (Memberships)
        // Load memberships from cache so we have them even if offline
        const cachedMemberships = localStorage.getItem(`cachedUserMemberships_${user.id}`);
        if (cachedMemberships)
        {
            try
            {
                userMemberships = JSON.parse(cachedMemberships);
                console.log("Loaded cached memberships:", userMemberships.length);
            } catch (e)
            {
                console.warn("Error parsing cached memberships", e);
            }
        }

        // 2. OPTIMISTIC LOADING
        // Immediately try to load based on localStorage to give instant feedback
        const savedOrgId = localStorage.getItem('activeOrganizationId');
        const isMaster = !!(window.authModule && window.authModule.isMasterAdmin && window.authModule.isMasterAdmin());
        let skippedDisabledOptimistic = false;
        if (savedOrgId)
        {
            const cachedMem = userMemberships.find(m => m.organization_id === savedOrgId);
            if (cachedMem && cachedMem.organization && cachedMem.organization.is_disabled && !isMaster)
            {
                console.log('Optimistic load skipped: cached organization is disabled', savedOrgId);
                skippedDisabledOptimistic = true;
                window.activeOrganizationId = null;
                localStorage.removeItem('activeOrganizationId');
                localStorage.removeItem('activeOrganizationName');
            } else
            {
                console.log('Optimistic load: found saved org ID', savedOrgId);
                window.activeOrganizationId = savedOrgId; // Set temporarilly

                // --- NEW: Optimistic Role Update ---
                // If we have cached memberships, we know the role!
                // DO THIS BEFORE loading songs so the render knows we are admin
                if (cachedMem && window.authModule && window.authModule.refreshUserRole)
                {
                    await window.authModule.refreshUserRole(user.id, savedOrgId, cachedMem.role);
                }

                // Trigger data load in background (optimistic)
                // Now that role is set, this render will be correct
                window.songsModule.populateSongDatabaseTable(savedOrgId);
                if (window.setlistModule) window.setlistModule.loadSetlistFromSupabase(savedOrgId);

                // Update Title (Provisionally)
                const savedName = localStorage.getItem('activeOrganizationName');
                if (churchNameDisplay)
                {
                    churchNameDisplay.textContent = savedName ? `Church: ${savedName}` : 'Loading Church...';
                }
                // Update nav brand with the saved church name
                if (savedName && window.updateNavBrand)
                {
                    window.updateNavBrand(savedName);
                }
            }
        }

        // 3. Official Membership Fetch (Soft Timeout)
        // We race the fetch against a 4s timer. If timeout wins, we assume "Offline" 
        // and stick with optimistic data (if any).
        const fetchPromise = supabaseClient
            .from('organization_members')
            .select('id, user_id, organization_id, role, joined_at')
            .eq('user_id', user.id);

        let timeoutId;
        const timeoutPromise = new Promise(resolve =>
        {
            timeoutId = setTimeout(() => resolve('TIMEOUT'), 4000);
        });

        const raceResult = await Promise.race([fetchPromise, timeoutPromise]);
        clearTimeout(timeoutId);

        if (raceResult === 'TIMEOUT')
        {
            console.log("Network slow. Using cached membership data.");

            // If we have no cache, we are in a tough spot. We don't know if the user is a member.
            // But for UX, we should probably default to 'User' access if we have a saved Org ID, 
            // so they're not locked out of their own potential church.
            if (userMemberships.length === 0 && savedOrgId && !skippedDisabledOptimistic && window.authModule)
            {
                console.warn("No cache found on timeout. Defaulting to 'User' role.");
                // Force 'User' role so buttons appear
                window.authModule.refreshUserRole(user.id, savedOrgId, 'User');
            }

            return;
        }

        const { data: membershipsData, error: memError } = raceResult;

        console.log('Memberships fetch result:', { count: membershipsData?.length, error: memError });

        if (memError) throw memError;

        let memberships = membershipsData || [];

        if (memberships.length === 0)
        {
            console.warn("No memberships found for user", user.id);
            userMemberships = [];
            localStorage.removeItem(`cachedUserMemberships_${user.id}`); // Clear cache

            window.activeOrganizationId = null;
            localStorage.removeItem('activeOrganizationId');
            if (churchNameDisplay) churchNameDisplay.textContent = 'Join a Church';
            // Reset nav brand to default
            if (window.updateNavBrand)
            {
                window.updateNavBrand(null);
            }
            // openOrganizationModal(); // DO NOT POP UP IMMEDIATELY
            // Clear the optimistic data if it was wrong
            window.songsModule.populateSongDatabaseTable(null);
            if (window.setlistModule) window.setlistModule.loadSetlistFromSupabase(null);
            return;
        }

        // 4. Fetch Organization Details
        const orgIds = memberships.map(m => m.organization_id);
        const { data: orgs, error: orgError } = await supabaseClient
            .from('organizations')
            .select('id, name, is_disabled')
            .in('id', orgIds);

        if (orgError) throw orgError;

        // Combine
        // Filter out memberships where the organization no longer exists
        const validMemberships = memberships.filter(m => orgs.some(o => o.id === m.organization_id));
        userMemberships = validMemberships.map(m => ({
            ...m,
            organization: orgs.find(o => o.id === m.organization_id)
        }));

        // UPDATE CACHE
        safeSetItem(`cachedUserMemberships_${user.id}`, JSON.stringify(userMemberships));

        // 5. Reconcile Optimistic State
        // Check if the saved ID is actually valid in the fetched memberships
        const verifiedMembership = savedOrgId ? userMemberships.find(m => m.organization_id === savedOrgId) : null;
        const isMasterNow = !!(window.authModule && window.authModule.isMasterAdmin && window.authModule.isMasterAdmin());

        if (verifiedMembership)
        {
            if (verifiedMembership.organization && verifiedMembership.organization.is_disabled && !isMasterNow)
            {
                window.activeOrganizationId = null;
                localStorage.removeItem('activeOrganizationId');
                localStorage.removeItem('activeOrganizationName');
                if (churchNameDisplay) churchNameDisplay.textContent = 'Select a Church';
                if (window.updateNavBrand)
                {
                    window.updateNavBrand(null);
                }
                if (window.songsModule) window.songsModule.populateSongDatabaseTable(null);
                if (window.setlistModule) window.setlistModule.loadSetlistFromSupabase(null);
                showDisabledOrganizationModal(verifiedMembership.organization.name);
            } else
            {
                // Success! The optimistic load was correct (or the org is now enabled).
                window.activeOrganizationId = savedOrgId;
                safeSetItem('activeOrganizationId', savedOrgId);
                safeSetItem('activeOrganizationName', verifiedMembership.organization.name);
                if (churchNameDisplay) churchNameDisplay.textContent = `Church: ${verifiedMembership.organization.name}`;
                // Update nav brand with the church name
                if (window.updateNavBrand)
                {
                    window.updateNavBrand(verifiedMembership.organization.name);
                }
                if (window.authModule && window.authModule.refreshUserRole)
                {
                    // Pass the verified role
                    window.authModule.refreshUserRole(verifiedMembership.user_id, savedOrgId, verifiedMembership.role);
                }
                if (skippedDisabledOptimistic)
                {
                    window.songsModule.populateSongDatabaseTable(savedOrgId);
                    if (window.setlistModule) window.setlistModule.loadSetlistFromSupabase(savedOrgId);
                }
            }
        } else
        {
            // The saved ID was NOT valid (user maybe left that church?)
            // Or this is a fresh login with no saved ID.
            if (userMemberships.length === 1)
            {
                setActiveOrganization(userMemberships[0].organization_id);
            } else
            {
                // But wait, if we are here, it means we fetched memberships successfully.
                // If the SavedOrgID isn't in them, we must clear it.
                // UNLESS we want to be super persistent? No, if we have fresh data saying "you aren't a member", we should respect it.
                window.activeOrganizationId = null;
                if (churchNameDisplay) churchNameDisplay.textContent = 'Select a Church';
                // Reset nav brand to default
                if (window.updateNavBrand)
                {
                    window.updateNavBrand(null);
                }
                // openOrganizationModal(); // DO NOT POP UP IMMEDIATELY
                if (savedOrgId)
                {
                    window.songsModule.populateSongDatabaseTable(null);
                    window.setlistModule.loadSetlistFromSupabase(null);
                }
            }
        }

        lastInitializedUser = user.id;

    } catch (err)
    {
        console.error("Critical error in initializeOrganizationState:", err);
        // Do not alert aggressively for timeouts unless persistent
    } finally
    {
        isInitializing = false;
    }
}

/**
 * Completely clears the organization state (e.g., on logout).
 */
function clearOrganizationState()
{
    window.activeOrganizationId = null;
    userMemberships = [];
    lastInitializedUser = null;
    isInitializing = false; // Reset lock just in case

    const churchNameDisplay = document.getElementById('textdiv');
    if (churchNameDisplay) churchNameDisplay.textContent = 'The Praise and Worship App';

    localStorage.removeItem('activeOrganizationId');
    localStorage.removeItem('activeOrganizationName');

    if (window.songsModule) window.songsModule.populateSongDatabaseTable(null);
    if (window.setlistModule) window.setlistModule.loadSetlistFromSupabase(null);
}

/**
 * Sets the active organization and refreshes the app's data.
 * @param {string} organizationId - The UUID of the organization to activate.
 */
function setActiveOrganization(organizationId)
{
    const membership = userMemberships.find(m => m.organization_id === organizationId);
    if (!membership)
    {
        console.error(`Attempted to switch to an invalid organization: ${organizationId}`);
        return;
    }

    // Check if organization is disabled (Master Admin can still access)
    const isMaster = !!(window.authModule && window.authModule.isMasterAdmin && window.authModule.isMasterAdmin());
    if (membership.organization && membership.organization.is_disabled && !isMaster)
    {
        showDisabledOrganizationModal(membership.organization.name);
        return;
    }

    if (window.activeOrganizationId === organizationId) return; // No change

    window.activeOrganizationId = organizationId;
    safeSetItem('activeOrganizationId', organizationId); // Persist ID
    safeSetItem('activeOrganizationName', membership.organization.name); // Persist Name

    const churchNameDisplay = document.getElementById('textdiv');
    if (churchNameDisplay)
    {
        churchNameDisplay.textContent = `Church: ${membership.organization.name}`;
    }

    // Update nav brand with the church name and hide subtitle
    if (window.updateNavBrand)
    {
        window.updateNavBrand(membership.organization.name);
    }

    // Update navigation bar with organization and role info
    if (window.updateNavInfo)
    {
        window.updateNavInfo(membership.organization.name, membership.role);
    }

    // Refresh User Role for this new Org (Pass Known Role!)
    if (window.authModule && window.authModule.refreshUserRole)
    {
        console.log(`Setting active org ${organizationId}. user=${membership.user_id}, role=${membership.role}`);
        window.authModule.refreshUserRole(membership.user_id, organizationId, membership.role);
    }

    // --- CRITICAL: Reload data for the new organization ---
    window.songsModule.populateSongDatabaseTable(organizationId);
    if (window.setlistModule && window.setlistModule.loadSetlistFromSupabase)
    {
        window.setlistModule.loadSetlistFromSupabase(organizationId);
    }

    // Close the modal
    const orgModal = document.getElementById('organization-modal');
    if (orgModal) orgModal.style.display = 'none';
}

/**
 * Show error modal when organization is disabled/unpaid
 */
function showDisabledOrganizationModal(organizationName)
{
    const modal = document.getElementById('disabled-org-modal');
    const nameSpan = modal ? modal.querySelector('.disabled-org-name') : null;
    if (modal && nameSpan)
    {
        nameSpan.textContent = organizationName;
        modal.style.display = 'block';
    }
}

/**
 * Opens the modal and populates it with the user's current organizations.
 */
function openOrganizationModal()
{
    const orgModal = document.getElementById('organization-modal');
    const orgList = document.getElementById('organization-list');
    if (!orgModal || !orgList) return;

    orgList.innerHTML = ''; // Clear previous list

    if (userMemberships.length === 0)
    {
        const emptyLi = document.createElement('li');
        emptyLi.textContent = 'You have not joined any churches yet. Use the form below.';
        orgList.appendChild(emptyLi);
    } else
    {
        userMemberships.forEach(membership =>
        {
            const li = document.createElement('li');
            li.style.display = 'flex';
            li.style.justifyContent = 'space-between';
            li.style.alignItems = 'center';
            li.style.padding = '8px 0';

            const nameSpan = document.createElement('span');
            nameSpan.style.flex = '1';
            nameSpan.style.marginRight = '15px';
            nameSpan.textContent = `${membership.organization.name} (Role: ${membership.role})`;

            const actionsDiv = document.createElement('div');
            actionsDiv.style.display = 'flex';
            actionsDiv.style.gap = '8px';

            const leaveBtn = document.createElement('button');
            leaveBtn.type = 'button';
            leaveBtn.className = 'modal-btn leave-org-btn';
            leaveBtn.dataset.orgId = membership.organization_id;
            leaveBtn.dataset.orgName = membership.organization.name;
            leaveBtn.style.backgroundColor = '#666';
            leaveBtn.style.padding = '6px 12px';
            leaveBtn.style.fontSize = '12px';
            leaveBtn.textContent = 'Leave';

            const switchBtn = document.createElement('button');
            switchBtn.type = 'button';
            switchBtn.className = 'modal-btn switch-org-btn';
            switchBtn.dataset.orgId = membership.organization_id;
            switchBtn.style.padding = '6px 12px';
            switchBtn.style.fontSize = '12px';
            switchBtn.textContent = 'Select';

            actionsDiv.appendChild(leaveBtn);
            actionsDiv.appendChild(switchBtn);
            li.appendChild(nameSpan);
            li.appendChild(actionsDiv);

            orgList.appendChild(li);
        });
    }

    orgModal.style.display = 'block';
}

/**
 * Normalizes an organization code by removing spaces, special characters,
 * and converting to uppercase for consistent matching.
 */
function normalizeOrgCode(code)
{
    // Remove all spaces, hyphens, underscores, and special characters
    // Keep only alphanumeric characters
    // Convert to uppercase for case-insensitive matching
    return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Handles the logic for joining a new church using a signup code.
 */
async function joinOrganization()
{
    const supabaseClient = window.getSupabaseClient();
    const codeInput = document.getElementById('join-code-input');
    const joinMsg = document.getElementById('join-org-msg');
    const codePreview = document.getElementById('join-code-preview');
    const rawCode = codeInput.value;
    const normalizedCode = normalizeOrgCode(rawCode);

    if (!normalizedCode)
    {
        joinMsg.textContent = "Please enter a code.";
        if (codePreview) codePreview.textContent = '';
        return;
    }

    // Show what we're sending (for user transparency)
    if (codePreview)
    {
        codePreview.textContent = rawCode !== normalizedCode ? `Code being checked: ${normalizedCode}` : '';
    }

    joinMsg.textContent = "Verifying code...";
    joinMsg.style.color = '#333';

    let orgName = '';

    const { data: rpcData, error: rpcError } = await supabaseClient.rpc('join_organization_by_code', { p_code: normalizedCode });

    if (rpcError)
    {
        if (rpcError.code === 'PGRST202' || rpcError.code === '42883')
        {
            // Graceful fallback when join_organization_by_code RPC is not yet deployed
            const { data: orgData, error: fallbackRpcError } = await supabaseClient.rpc('get_org_by_code', { code_input: normalizedCode });
            const org = orgData && orgData.length > 0 ? orgData[0] : null;

            if (fallbackRpcError || !org || !org.id)
            {
                joinMsg.textContent = "Invalid or expired code.";
                joinMsg.style.color = 'red';
                return;
            }

            const { data: { user } } = await supabaseClient.auth.getUser();
            if (!user)
            {
                joinMsg.textContent = "Please log in to join a church.";
                joinMsg.style.color = 'red';
                return;
            }

            const { error: insertError } = await supabaseClient
                .from('organization_members')
                .insert({ organization_id: org.id, user_id: user.id, role: 'User' });

            if (insertError)
            {
                joinMsg.textContent = insertError.code === '23505' ? "You are already a member of this church." : `Error: ${insertError.message}`;
                joinMsg.style.color = 'red';
                return;
            }

            orgName = org.name;
        } else if (rpcError.code === '23505')
        {
            joinMsg.textContent = "You are already a member of this church.";
            joinMsg.style.color = 'red';
            return;
        } else
        {
            joinMsg.textContent = `Error: ${rpcError.message}`;
            joinMsg.style.color = 'red';
            return;
        }
    } else
    {
        const joined = Array.isArray(rpcData) ? rpcData[0] : rpcData;
        if (!joined || !joined.organization_id)
        {
            joinMsg.textContent = "Invalid or expired code.";
            joinMsg.style.color = 'red';
            return;
        }
        orgName = joined.organization_name;
    }

    joinMsg.textContent = `Successfully joined ${orgName}!`;
    joinMsg.style.color = 'green';
    codeInput.value = '';
    if (codePreview) codePreview.textContent = '';

    // Refresh everything
    await initializeOrganizationState();
    // Re-render the list inside the modal with the new church
    openOrganizationModal();
}

/**
 * Shows the confirmation modal for leaving a church
 */
function showLeaveConfirmation(orgId, orgName)
{
    const confirmModal = document.getElementById('confirmation-modal');
    const confirmMsg = document.getElementById('confirmation-message');
    const confirmYes = document.getElementById('confirm-yes-btn');
    const confirmNo = document.getElementById('confirm-no-btn');

    if (!confirmModal || !confirmMsg || !confirmYes || !confirmNo) return;

    confirmMsg.textContent = `Hey, are you sure that you want to leave the church "${orgName}"?`;

    // Cleanup previous listeners
    const newConfirmYes = confirmYes.cloneNode(true);
    const newConfirmNo = confirmNo.cloneNode(true);
    confirmYes.parentNode.replaceChild(newConfirmYes, confirmYes);
    confirmNo.parentNode.replaceChild(newConfirmNo, confirmNo);

    newConfirmNo.onclick = () =>
    {
        confirmModal.style.display = 'none';
    };

    newConfirmYes.onclick = async () =>
    {
        confirmModal.style.display = 'none';
        await leaveOrganization(orgId);
    };

    confirmModal.style.display = 'block';
}

/**
 * Logical removal of membership
 */
async function leaveOrganization(orgId)
{
    const supabaseClient = window.getSupabaseClient();
    const { data: { user } } = await supabaseClient.auth.getUser();

    if (!user) return;

    try
    {
        const { error } = await supabaseClient
            .from('organization_members')
            .delete()
            .eq('organization_id', orgId)
            .eq('user_id', user.id);

        if (error) throw error;

        // If the org we left was the active one, clear it
        if (window.activeOrganizationId === orgId)
        {
            window.activeOrganizationId = null;
            localStorage.removeItem('activeOrganizationId');
            localStorage.removeItem('activeOrganizationName');
        }

        // Refresh state
        await initializeOrganizationState();

        // Re-open/refresh modal
        openOrganizationModal();

    } catch (err)
    {
        console.error("Error leaving organization:", err);
        alert("Failed to leave the church: " + err.message);
    }
}

// Export functions to be used in init.js
window.organizationModule = {
    initializeOrganizationState,
    setActiveOrganization,
    showDisabledOrganizationModal,
    openOrganizationModal,
    joinOrganization,
    clearOrganizationState,
    normalizeOrgCode,
    showLeaveConfirmation,
    leaveOrganization
};