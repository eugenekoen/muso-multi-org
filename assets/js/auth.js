/**
 * Authentication Module
 * Handles user authentication (login, signup, logout)
 */

const MASTER_ADMIN_EMAIL = 'eugenekoenn@gmail.com';
let currentUserRole = null;
let currentUserName = null;
let isMasterAdminUser = false;

function getAppBaseUrl()
{
    if (typeof window !== 'undefined' && window.location && (window.location.protocol === 'http:' || window.location.protocol === 'https:'))
    {
        return window.location.origin;
    }
    return 'https://mihn.co.za';
}

function isMasterAdmin()
{
    return isMasterAdminUser;
}

function isOrgAdmin()
{
    return String(currentUserRole || '').toLowerCase() === 'admin';
}

function canEditActiveOrg()
{
    return (isOrgAdmin() || isMasterAdmin()) && !!window.activeOrganizationId;
}

function canManageUsers()
{
    return (isOrgAdmin() || isMasterAdmin()) && !!window.activeOrganizationId;
}

/**
 * Fetches the user's full name from the profiles table
 */
async function fetchUserName(userId)
{
    const supabaseClient = window.getSupabaseClient();
    if (!userId) return 'User';
    try
    {
        const { data, error } = await supabaseClient
            .from('profiles')
            .select('full_name')
            .eq('id', userId)
            .maybeSingle();

        if (error)
        {
            throw error;
        }

        return data?.full_name || 'User';
    } catch (error)
    {
        console.error("Error fetching user name:", error);
        return 'User';
    }
}

async function fetchUserRole(userId, passedOrgId)
{
    const supabaseClient = window.getSupabaseClient();
    if (!userId) return 'User';
    try
    {
        const orgId = passedOrgId || window.activeOrganizationId; // Prefer passed ID
        if (!orgId)
        {
            return 'User';
        }

        const { data, error } = await supabaseClient
            .from('organization_members')
            .select('role')
            .eq('user_id', userId)
            .eq('organization_id', orgId)
            .maybeSingle();

        if (error)
        {
            throw error;
        }

        return data ? data.role : 'User';
    } catch (error)
    {
        console.error("Error fetching user role:", error);
        return 'User';
    }
}

async function signInWithEmail(email, password)
{
    const supabaseClient = window.getSupabaseClient();
    // Just authenticate directly - Supabase Auth handles user existence check
    try
    {
        const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
        return { data, error };
    } catch (err)
    {
        return { data: null, error: err };
    }
}

async function signOut()
{
    const supabaseClient = window.getSupabaseClient();
    const { error } = await supabaseClient.auth.signOut();
    return { error };
}

async function signUpUser(name, email, password)
{
    const supabaseClient = window.getSupabaseClient();

    // Sign up the user in Auth
    // Note: Supabase will return the user with an empty identities array if email already exists
    const { data, error } = await supabaseClient.auth.signUp({
        email: email,
        password: password,
        options: {
            emailRedirectTo: `${getAppBaseUrl()}/?confirmed=true`,
            data: {
                full_name: name
            }
        }
    });

    console.log('signUpUser: auth signup response', {
        userId: data?.user?.id,
        hasSession: !!data?.session,
        identitiesLength: data?.user?.identities?.length,
        authError: error
    });

    // Backup check: if email already exists (Supabase returns user with identities array empty if email taken)
    // This happens when email confirmation is enabled and email already exists
    if (data?.user && !error)
    {
        if (!data.user.identities || data.user.identities.length === 0)
        {
            console.log('Email already registered - identities array is empty');
            // Email already registered
            return {
                data: null,
                error: { message: 'Email is already registered. Please log in instead.' }
            };
        }
    }

    // Only call create_profile_for_current_user if an active session exists;
    // otherwise the database trigger creates the profile safely.
    if (data?.user && data?.session && !error)
    {
        try
        {
            console.log('signUpUser: calling create_profile_for_current_user RPC for user', data.user.id);
            const { error: rpcErr } = await supabaseClient.rpc('create_profile_for_current_user');
            if (rpcErr)
            {
                console.error('Profile RPC insert failed after signUp:', rpcErr);
            } else
            {
                console.log('Profile RPC insert succeeded');
            }
        } catch (profileError)
        {
            console.error('Profile RPC insert threw:', profileError);
        }
    }

    console.log('signUpUser: final result', { success: !error, errorMsg: error?.message });
    return { data, error };
}

async function sendResetPasswordEmail(email)
{
    const supabaseClient = window.getSupabaseClient();
    const { data, error } = await supabaseClient.auth.resetPasswordForEmail(email, {
        redirectTo: `${getAppBaseUrl()}/`,
    });
    return { data, error };
}

async function updatePassword(newPassword)
{
    const supabaseClient = window.getSupabaseClient();
    const { data, error } = await supabaseClient.auth.updateUser({
        password: newPassword
    });
    return { data, error };
}

async function updateAuthState(user)
{
    const loginModalBtn = document.getElementById('login-modal-btn');
    const signupModalBtn = document.getElementById('signup-modal-btn');
    const logoutBtn = document.getElementById('logout-btn');
    const manageSetlistBtn = document.getElementById('manage-setlist-btn');
    const addSongBtnTrigger = document.getElementById('add-song-btn');
    const userManagementBtn = document.getElementById('user-management-btn');
    const keyManagerBtn = document.getElementById('key-manager-btn');
    const searchOnlineBtn = document.getElementById('search-online-btn');
    const switchChurchBtn = document.getElementById('switch-church-btn');
    const prefsBtn = document.getElementById('user-preferences-btn');
    const scheduleManagerBtn = document.getElementById('schedule-manager-btn');
    const viewScheduleBtn = document.getElementById('view-schedule-btn');

    document.body.classList.toggle('logged-in', !!user);

    // Toggle between landing page and dashboard
    if (window.toggleAppView)
    {
        window.toggleAppView(!!user);
    }

    if (user)
    {
        isMasterAdminUser = (user?.email || '').toLowerCase() === MASTER_ADMIN_EMAIL;

        if (loginModalBtn) loginModalBtn.style.display = 'none';
        if (signupModalBtn) signupModalBtn.style.display = 'none';

        // Reset logout button if it was stuck
        if (logoutBtn)
        {
            logoutBtn.style.display = 'inline-block';
            logoutBtn.textContent = 'Logout';
            logoutBtn.disabled = false;
        }

        // Show the switch church button when logged in
        if (switchChurchBtn) switchChurchBtn.style.display = 'inline-block';

        // Show the preferences gear button
        if (prefsBtn) prefsBtn.style.display = 'flex';

        // Fetch and set the user's name
        currentUserName = await fetchUserName(user.id);
        updateNavUserInfo();

        // Role fetching is now deferred to organization selection
        // We just ensure the basic state is "logged in" here
    } else
    {
        isMasterAdminUser = false;

        if (loginModalBtn) loginModalBtn.style.display = 'inline-block';
        if (signupModalBtn) signupModalBtn.style.display = 'inline-block';
        if (logoutBtn) logoutBtn.style.display = 'none';

        // Hide the switch church button when logged out
        if (switchChurchBtn) switchChurchBtn.style.display = 'none';

        // Hide the preferences gear button
        if (prefsBtn) prefsBtn.style.display = 'none';

        currentUserRole = null;
        currentUserName = null;
        updateNavUserInfo();
        if (manageSetlistBtn) manageSetlistBtn.style.display = 'none';
        if (addSongBtnTrigger) addSongBtnTrigger.style.display = 'none';
        if (userManagementBtn) userManagementBtn.style.display = 'none';
        if (searchOnlineBtn) searchOnlineBtn.style.display = 'none';
        if (keyManagerBtn) keyManagerBtn.style.display = 'none';

        // Hide Schedule Manager Buttons
        if (scheduleManagerBtn) scheduleManagerBtn.style.display = 'none';
        if (viewScheduleBtn) viewScheduleBtn.style.display = 'none';
    }
}

/**
 * Updates the navigation bar with user info (name and role)
 */
function updateNavUserInfo()
{
    const navOrgName = document.getElementById('nav-org-name');
    const navUserRole = document.getElementById('nav-user-role');

    if (navOrgName)
    {
        navOrgName.textContent = currentUserName || 'Loading...';
    }

    if (navUserRole)
    {
        navUserRole.textContent = currentUserRole || 'Member';
    }
}

// Export functions
window.authModule = {
    fetchUserRole,
    fetchUserName,
    signInWithEmail,
    signOut,
    signUpUser,
    updateAuthState,
    refreshUserRole,
    sendResetPasswordEmail,
    updatePassword,
    updateNavUserInfo,
    isMasterAdmin,
    isOrgAdmin,
    canEditActiveOrg,
    canManageUsers,
    getCurrentUserRole: () => currentUserRole,
    getCurrentUserName: () => currentUserName,
    setCurrentUserName: (name) => { currentUserName = name; }
};

/**
 * Refreshes the user role based on the current active organization.
 * Should be called whenever the organization changes.
 */
async function refreshUserRole(userId, orgId, knownRole = null)
{
    if (!userId || !orgId)
    {
        currentUserRole = 'User'; // Default safety
    } else if (knownRole)
    {
        // Optimization: Use the role we already know (e.g. from cached memberships)
        console.log("Using known role:", knownRole);
        currentUserRole = knownRole;
    } else
    {
        currentUserRole = await fetchUserRole(userId, orgId); // Pass orgId explicitly
    }

    // Update the nav bar to show the new role
    updateNavUserInfo();

    // Trigger UI updates that depend on the role
    updateUIForRole(!!userId);
}

/**
 * Internal helper to update UI elements based on current role
 */
function updateUIForRole(isLoggedIn)
{
    const manageSetlistBtn = document.getElementById('manage-setlist-btn');
    const addSongBtnTrigger = document.getElementById('add-song-btn');
    const searchOnlineBtn = document.getElementById('search-online-btn');
    const userManagementBtn = document.getElementById('user-management-btn');
    const keyManagerBtn = document.getElementById('key-manager-btn');

    if (!isLoggedIn)
    {
        // Logged out state handled in updateAuthState, but safety here:
        if (manageSetlistBtn) manageSetlistBtn.style.display = 'none';
        if (addSongBtnTrigger) addSongBtnTrigger.style.display = 'none';
        if (searchOnlineBtn) searchOnlineBtn.style.display = 'none';
        if (userManagementBtn) userManagementBtn.style.display = 'none';
        if (keyManagerBtn) keyManagerBtn.style.display = 'none';
        const scheduleManagerBtn = document.getElementById('schedule-manager-btn');
        const viewScheduleBtn = document.getElementById('view-schedule-btn');
        if (scheduleManagerBtn) scheduleManagerBtn.style.display = 'none';
        if (viewScheduleBtn) viewScheduleBtn.style.display = 'none';
        return;
    }

    // Role-Based Access Control (RBAC)
    // Admin: Full Access
    // User: Read Only (Can see Switch Church, Logout, but NO editing/adding)

    // Master Admin (Fixed email)
    const supabaseClient = window.getSupabaseClient();

    // Use getSession() which is synchronous if the session is already loaded in memory
    // This makes the UI update much faster than getUser()
    supabaseClient.auth.getSession().then(({ data: { session } }) =>
    {
        const user = session?.user;
        isMasterAdminUser = (user?.email || '').toLowerCase() === MASTER_ADMIN_EMAIL;

        const masterAdmin = isMasterAdmin();
        const isAdmin = isOrgAdmin();
        const hasActiveOrg = !!window.activeOrganizationId;
        const canEdit = canEditActiveOrg();
        const canManage = canManageUsers();

        console.log(`UpdateUIForRole: Role='${currentUserRole}', IsAdmin=${isAdmin}, IsMasterAdmin=${masterAdmin}, ActiveOrg=${window.activeOrganizationId}`);

        if (manageSetlistBtn) manageSetlistBtn.style.display = canEdit ? 'inline-block' : 'none';
        if (addSongBtnTrigger) addSongBtnTrigger.style.display = canEdit ? 'inline-block' : 'none';
        if (searchOnlineBtn) searchOnlineBtn.style.display = canEdit ? 'inline-block' : 'none';
        if (userManagementBtn) userManagementBtn.style.display = canManage ? 'inline-block' : 'none';
        if (keyManagerBtn) keyManagerBtn.style.display = masterAdmin ? 'inline-block' : 'none';

        // Schedule Manager Logic
        const scheduleManagerBtn = document.getElementById('schedule-manager-btn');
        const viewScheduleBtn = document.getElementById('view-schedule-btn');

        // Admin or Master Admin sees "Schedule Manager", Non-Admin (but logged in) sees "View Schedule"
        if (scheduleManagerBtn) scheduleManagerBtn.style.display = (isAdmin || masterAdmin) && hasActiveOrg ? 'inline-block' : 'none';
        if (viewScheduleBtn) viewScheduleBtn.style.display = !(isAdmin || masterAdmin) && hasActiveOrg ? 'inline-block' : 'none';
    });
}
