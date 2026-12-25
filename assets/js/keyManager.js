/**
 * Key Manager Module
 * Handles organization management for the Master Admin
 */

async function populateKeyManagerModal()
{
    const supabaseClient = window.getSupabaseClient();
    const orgTableBody = document.querySelector('#org-management-table tbody');
    const msgEl = document.getElementById('key-manager-msg');

    if (!orgTableBody) return;

    orgTableBody.innerHTML = '<tr><td colspan="5">Loading organizations...</td></tr>';

    try
    {
        const { data: organizations, error } = await supabaseClient
            .from('organizations')
            .select('id, name, signup_code, is_disabled')
            .order('name', { ascending: true });

        if (error) throw error;

        orgTableBody.innerHTML = '';

        if (!organizations || organizations.length === 0)
        {
            orgTableBody.innerHTML = '<tr><td colspan="4">No organizations found.</td></tr>';
            return;
        }

        organizations.forEach(org =>
        {
            const row = orgTableBody.insertRow();
            const statusText = org.is_disabled ? 'Disabled' : 'Active';
            const statusColor = org.is_disabled ? '#f44336' : '#4CAF50';
            const toggleBtnText = org.is_disabled ? 'Enable' : 'Disable';
            const toggleBtnColor = org.is_disabled ? '#4CAF50' : '#f44336';

            const nameCell = row.insertCell();
            nameCell.className = 'name-col';
            nameCell.textContent = org.name || '';

            const codeCell = row.insertCell();
            codeCell.className = 'code-col';
            const codeInput = document.createElement('input');
            codeInput.type = 'text';
            codeInput.className = 'org-code-input';
            codeInput.dataset.orgId = org.id;
            codeInput.value = org.signup_code || '';
            codeCell.appendChild(codeInput);

            const statusCell = row.insertCell();
            statusCell.className = 'status-col';
            const statusSpan = document.createElement('span');
            statusSpan.style.color = statusColor;
            statusSpan.style.fontWeight = 'bold';
            statusSpan.textContent = statusText;
            statusCell.appendChild(statusSpan);

            const actionsCell = row.insertCell();
            actionsCell.className = 'actions-col';
            const dropdown = document.createElement('div');
            dropdown.className = 'action-dropdown';

            const dropdownBtn = document.createElement('button');
            dropdownBtn.type = 'button';
            dropdownBtn.className = 'action-dropdown-btn';
            dropdownBtn.appendChild(document.createTextNode('Actions '));
            const chevronIcon = document.createElement('i');
            chevronIcon.className = 'fa-solid fa-chevron-down';
            chevronIcon.style.fontSize = '10px';
            dropdownBtn.appendChild(chevronIcon);
            dropdownBtn.addEventListener('click', () => toggleActionDropdown(dropdownBtn));

            const dropdownContent = document.createElement('div');
            dropdownContent.className = 'action-dropdown-content';

            const updateBtn = document.createElement('button');
            updateBtn.type = 'button';
            updateBtn.className = 'update-org-code-btn';
            updateBtn.dataset.orgId = org.id;
            const saveIcon = document.createElement('i');
            saveIcon.className = 'fa-solid fa-save';
            updateBtn.appendChild(saveIcon);
            updateBtn.appendChild(document.createTextNode(' Update Code'));

            const toggleBtn = document.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.className = 'toggle-org-status-btn';
            toggleBtn.dataset.orgId = org.id;
            toggleBtn.style.color = toggleBtnColor;
            const powerIcon = document.createElement('i');
            powerIcon.className = 'fa-solid fa-power-off';
            toggleBtn.appendChild(powerIcon);
            toggleBtn.appendChild(document.createTextNode(` ${toggleBtnText}`));

            const deleteBtn = document.createElement('button');
            deleteBtn.type = 'button';
            deleteBtn.className = 'delete-org-btn text-danger';
            deleteBtn.dataset.orgId = org.id;
            const trashIcon = document.createElement('i');
            trashIcon.className = 'fa-solid fa-trash';
            deleteBtn.appendChild(trashIcon);
            deleteBtn.appendChild(document.createTextNode(' Delete'));

            dropdownContent.appendChild(updateBtn);
            dropdownContent.appendChild(toggleBtn);
            dropdownContent.appendChild(deleteBtn);
            dropdown.appendChild(dropdownBtn);
            dropdown.appendChild(dropdownContent);
            actionsCell.appendChild(dropdown);
        });

    } catch (error)
    {
        console.error("Error fetching organizations:", error);
        orgTableBody.innerHTML = '';
        const errRow = orgTableBody.insertRow();
        const errCell = errRow.insertCell();
        errCell.colSpan = 4;
        errCell.style.color = 'red';
        errCell.textContent = `Error: ${error.message}`;
    }
}

async function saveNewOrganization()
{
    const supabaseClient = window.getSupabaseClient();
    const nameInput = document.getElementById('new-org-name');
    const codeInput = document.getElementById('new-org-code');
    const msgEl = document.getElementById('key-manager-msg');
    const saveBtn = document.getElementById('save-new-org-btn');

    const name = nameInput.value.trim();
    const code = codeInput.value.trim();

    if (!name || !code)
    {
        showKeyManagerMessage("Church Name and Signup Code are required.", true);
        return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = 'Adding...';

    try
    {
        const { error } = await supabaseClient
            .from('organizations')
            .insert({ name, signup_code: code });

        if (error) throw error;

        showKeyManagerMessage("Successfully added organization.");
        nameInput.value = '';
        codeInput.value = '';
        await populateKeyManagerModal();

    } catch (error)
    {
        console.error("Error adding organization:", error);
        showKeyManagerMessage(`Error: ${error.message}`, true);
    } finally
    {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Add Church';
    }
}

async function updateOrganizationCode(orgId, newCode)
{
    const supabaseClient = window.getSupabaseClient();

    try
    {
        const { error } = await supabaseClient
            .from('organizations')
            .update({ signup_code: newCode })
            .eq('id', orgId);

        if (error) throw error;
        showKeyManagerMessage("Successfully updated signup code.");
    } catch (error)
    {
        console.error("Error updating organization code:", error);
        showKeyManagerMessage(`Error: ${error.message}`, true);
    }
}

async function toggleOrganizationDisableStatus(orgId)
{
    const supabaseClient = window.getSupabaseClient();

    try
    {
        // First, get the current status
        const { data: org, error: fetchError } = await supabaseClient
            .from('organizations')
            .select('is_disabled')
            .eq('id', orgId)
            .maybeSingle();

        if (fetchError) throw fetchError;

        const currentStatus = org?.is_disabled || false;
        const newStatus = !currentStatus;
        const action = newStatus ? 'disabled' : 'enabled';

        // Update the status
        const { error } = await supabaseClient
            .from('organizations')
            .update({ is_disabled: newStatus })
            .eq('id', orgId);

        if (error) throw error;
        showKeyManagerMessage(`Organization successfully ${action}.`);
        await populateKeyManagerModal();
    } catch (error)
    {
        console.error("Error toggling organization status:", error);
        showKeyManagerMessage(`Error: ${error.message}`, true);
    }
}

async function deleteOrganization(orgId)
{
    const supabaseClient = window.getSupabaseClient();

    if (!confirm("Are you sure you want to PERMANENTLY delete this organization? This will NOT remove the songs or members automatically (unless cascading is set), but the church itself will be gone."))
    {
        return;
    }

    try
    {
        const { error } = await supabaseClient
            .from('organizations')
            .delete()
            .eq('id', orgId);

        if (error) throw error;
        showKeyManagerMessage("Successfully deleted organization.");
        await populateKeyManagerModal();

        // Also update local membership state if the user was a member
        if (window.organizationModule)
        {
            // Remove from userMemberships directly to update UI instantly if the switch church modal is opened
            if (window.activeOrganizationId === orgId)
            {
                window.organizationModule.clearOrganizationState();
            }
            // Force re-initialization
            await window.organizationModule.initializeOrganizationState();
        }
    } catch (error)
    {
        console.error("Error deleting organization:", error);
        showKeyManagerMessage(`Error: ${error.message}`, true);
    }
}

function showKeyManagerMessage(message, isError = false)
{
    const msgEl = document.getElementById('key-manager-msg');
    if (!msgEl) return;
    msgEl.textContent = message;
    msgEl.style.color = isError ? 'red' : 'green';
    setTimeout(() => { msgEl.textContent = ''; }, 4000);
}

function toggleActionDropdown(btn)
{
    const dropdown = btn.parentElement;
    const wasOpen = dropdown.classList.contains('show');

    // Close all other dropdowns first
    document.querySelectorAll('.action-dropdown').forEach(d =>
    {
        d.classList.remove('show', 'drop-up');
    });

    if (wasOpen) return;

    // Check if dropdown would overflow the modal-content scroll area
    const modalContent = dropdown.closest('.modal-content');
    if (modalContent)
    {
        const modalRect = modalContent.getBoundingClientRect();
        const btnRect = btn.getBoundingClientRect();
        const spaceBelow = modalRect.bottom - btnRect.bottom;

        if (spaceBelow < 160)
        {
            dropdown.classList.add('drop-up');
        }
    }

    dropdown.classList.add('show');
}

// Export functions
window.keyManagerModule = {
    populateKeyManagerModal,
    saveNewOrganization,
    updateOrganizationCode,
    toggleOrganizationDisableStatus,
    deleteOrganization,
    showKeyManagerMessage
};

// Expose globally for inline onclick handlers
window.toggleActionDropdown = toggleActionDropdown;
