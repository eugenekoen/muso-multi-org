import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"
import nodemailer from "npm:nodemailer"

/**
 * send-schedule-reminders
 * Triggered every Wednesday to notify Sunday's team using Zoho SMTP.
 */

serve(async (req) => {
    try {
        // Authenticate caller BEFORE doing any DB/SMTP work
        const cronSecret = Deno.env.get('CRON_SECRET') ?? ''
        const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
        const headerCronSecret = req.headers.get('x-cron-secret') ?? ''
        const authHeader = req.headers.get('authorization') ?? ''
        const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i)
        const bearerToken = bearerMatch ? bearerMatch[1].trim() : ''

        const isCronAuthorized =
            cronSecret.length > 0 &&
            headerCronSecret.length > 0 &&
            timingSafeEqual(headerCronSecret, cronSecret)
        const isServiceAuthorized =
            supabaseServiceKey.length > 0 &&
            bearerToken.length > 0 &&
            timingSafeEqual(bearerToken, supabaseServiceKey)

        if (!isCronAuthorized && !isServiceAuthorized) {
            return new Response(JSON.stringify({ error: 'Unauthorized' }), {
                status: 401,
                headers: { 'Content-Type': 'application/json' },
            })
        }

        const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
        const supabase = createClient(supabaseUrl, supabaseServiceKey)

        // SMTP Config from Supabase Secrets
        const smtpHost = Deno.env.get('SMTP_HOST') || 'smtp.zoho.com'
        const smtpPort = parseInt(Deno.env.get('SMTP_PORT') || '465')
        const smtpUser = Deno.env.get('SMTP_USER')
        const smtpPass = Deno.env.get('SMTP_PASS')

        // 1. Calculate upcoming Sunday in configured timezone (no UTC midnight drift)
        const timeZone = Deno.env.get('SCHEDULE_TIMEZONE') || 'Africa/Johannesburg'
        const { dateString, sundayDate } = getUpcomingSunday(timeZone)

        console.log(`Checking Sunday (${timeZone}): ${dateString}`)

        // 2. Fetch all schedules for this Sunday
        const { data: schedules, error: scheduleError } = await supabase
            .from('service_schedules')
            .select('*, organizations(name, is_disabled)')
            .eq('service_date', dateString)

        if (scheduleError) throw scheduleError

        console.log(`Found ${schedules?.length || 0} schedules for ${dateString}`)

        if (!schedules || schedules.length === 0) {
            return new Response(JSON.stringify({
                message: "Sync complete",
                service_date: dateString,
                sent: 0,
                skipped: 0,
                failed: 0,
            }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            })
        }

        // 3. Load idempotency log for this service date (continue gracefully if table missing)
        const sentKeys = new Set<string>()
        const { data: existingLogs, error: logsError } = await supabase
            .from('reminder_logs')
            .select('schedule_id, user_id')
            .eq('service_date', dateString)

        if (logsError) {
            console.warn('Could not query reminder_logs (continuing without prior dedup state):', logsError.message)
        } else if (existingLogs) {
            for (const log of existingLogs) {
                sentKeys.add(`${log.schedule_id}:${log.user_id}`)
            }
        }

        let sent = 0
        let skipped = 0
        let failed = 0

        // 4. Setup Nodemailer Transporter
        const transporter = nodemailer.createTransport({
            host: smtpHost,
            port: smtpPort,
            secure: smtpPort === 465,
            auth: {
                user: smtpUser,
                pass: smtpPass,
            },
        })

        // 5. Process each organization's schedule
        for (const schedule of schedules) {
            if (schedule.organizations?.is_disabled === true) {
                console.log(`Skipping disabled org schedule ${schedule.id}`)
                continue
            }

            const orgName = schedule.organizations?.name || "Your Team"

            // Collect all user IDs involved
            const rawUserIds = new Set<string>()
            const rolesMap: Record<string, string | null | undefined> = {
                'Leader': schedule.leader_id,
                'Bass': schedule.bass_id,
                'Keys': schedule.keys_id,
                'Piano': schedule.piano_id,
                'Drums': schedule.drums_id,
                'Sound': schedule.sound_id,
                'AV': schedule.av_id,
            }

            Object.values(rolesMap).forEach(id => { if (id) rawUserIds.add(id) })
            if (Array.isArray(schedule.guitar_ids)) {
                schedule.guitar_ids.forEach((id: string) => { if (id) rawUserIds.add(id) })
            }
            if (Array.isArray(schedule.vocals_ids)) {
                schedule.vocals_ids.forEach((id: string) => { if (id) rawUserIds.add(id) })
            }

            if (schedule.custom_roles && typeof schedule.custom_roles === 'object') {
                Object.values(schedule.custom_roles).forEach((val: any) => {
                    if (Array.isArray(val)) val.forEach((id: any) => { if (id) rawUserIds.add(id) })
                    else if (typeof val === 'string' && val) rawUserIds.add(val)
                })
            }

            if (rawUserIds.size === 0) {
                console.log(`No users scheduled for org ${orgName}`)
                continue
            }

            // Filter to active organization members only
            const { data: activeMembers, error: memberError } = await supabase
                .from('organization_members')
                .select('user_id')
                .eq('organization_id', schedule.organization_id)

            if (memberError) {
                console.error(`Error fetching organization members for ${orgName}:`, memberError)
                continue
            }

            const activeMemberIds = new Set<string>((activeMembers || []).map((m: any) => m.user_id))
            const userIds = Array.from(rawUserIds).filter(id => activeMemberIds.has(id))

            console.log(`Org: ${orgName}, Active scheduled users: ${userIds.length}`)

            if (userIds.length === 0) {
                console.log(`No active members scheduled for org ${orgName}`)
                continue
            }

            // 6. Fetch Profiles
            const { data: profiles, error: profileError } = await supabase
                .from('profiles')
                .select('id, full_name, email')
                .in('id', userIds)

            if (profileError) {
                console.error(`Error fetching profiles for ${orgName}:`, profileError)
                continue
            }

            console.log(`Found ${profiles?.length || 0} profiles in DB for org ${orgName}`)

            // 7. Build Team Detail List (active members only)
            const getProfile = (id: string) => (profiles || []).find((p: any) => p.id === id) || { full_name: 'Unknown', email: null }
            const teamDetails: Array<{ role: string; name: string }> = []

            Object.entries(rolesMap).forEach(([role, id]) => {
                if (id && activeMemberIds.has(id)) {
                    teamDetails.push({ role, name: getProfile(id).full_name })
                }
            })
            if (Array.isArray(schedule.guitar_ids)) {
                schedule.guitar_ids.forEach((id: string) => {
                    if (id && activeMemberIds.has(id)) {
                        teamDetails.push({ role: 'Guitar', name: getProfile(id).full_name })
                    }
                })
            }
            if (Array.isArray(schedule.vocals_ids)) {
                schedule.vocals_ids.forEach((id: string) => {
                    if (id && activeMemberIds.has(id)) {
                        teamDetails.push({ role: 'Vocals', name: getProfile(id).full_name })
                    }
                })
            }
            if (schedule.custom_roles && typeof schedule.custom_roles === 'object') {
                Object.entries(schedule.custom_roles).forEach(([roleName, val]: [string, any]) => {
                    if (Array.isArray(val)) {
                        val.forEach((id: any) => {
                            if (id && activeMemberIds.has(id)) {
                                teamDetails.push({ role: roleName, name: getProfile(id).full_name })
                            }
                        })
                    } else if (typeof val === 'string' && val && activeMemberIds.has(val)) {
                        teamDetails.push({ role: roleName, name: getProfile(val).full_name })
                    }
                })
            }

            // 8. Send individual emails (with idempotency check)
            for (const profile of (profiles || [])) {
                const logKey = `${schedule.id}:${profile.id}`
                if (sentKeys.has(logKey)) {
                    skipped++
                    continue
                }

                if (!profile.email) {
                    console.log(`Skipping user ${profile.id} (no email)`)
                    skipped++
                    continue
                }

                const html = generateEmailHtml(profile.full_name, orgName, dateString, teamDetails)

                try {
                    await transporter.sendMail({
                        from: smtpUser,
                        to: profile.email,
                        subject: `Reminder: You are scheduled for Sunday, ${formatDate(sundayDate)}`,
                        html: html,
                    })
                    sent++
                    sentKeys.add(logKey)

                    const { error: insertLogError } = await supabase
                        .from('reminder_logs')
                        .insert({
                            schedule_id: schedule.id,
                            user_id: profile.id,
                            service_date: dateString,
                        })

                    if (insertLogError) {
                        console.warn(`Failed to insert reminder_log for schedule ${schedule.id}, user ${profile.id}:`, insertLogError.message)
                    }
                } catch (sendErr: any) {
                    failed++
                    console.error(`Send error for user ${profile.id}:`, sendErr?.message || sendErr)
                }
            }
        }

        return new Response(JSON.stringify({
            message: "Sync complete",
            service_date: dateString,
            sent,
            skipped,
            failed,
        }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        })

    } catch (error: any) {
        console.error("Critical Error:", error)
        return new Response(JSON.stringify({ error: error?.message || 'Internal server error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
        })
    }
})

function timingSafeEqual(a: string, b: string): boolean {
    const encoder = new TextEncoder()
    const aBytes = encoder.encode(a)
    const bBytes = encoder.encode(b)
    const maxLen = Math.max(aBytes.length, bBytes.length)
    let diff = aBytes.length ^ bBytes.length
    for (let i = 0; i < maxLen; i++) {
        diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0)
    }
    return diff === 0
}

function getUpcomingSunday(timeZone: string): { dateString: string; sundayDate: Date } {
    const localParts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).formatToParts(new Date())

    const year = Number(localParts.find(p => p.type === 'year')?.value)
    const month = Number(localParts.find(p => p.type === 'month')?.value)
    const day = Number(localParts.find(p => p.type === 'day')?.value)

    const localMidnightUtc = new Date(Date.UTC(year, month - 1, day))
    const daysUntilSunday = (7 - localMidnightUtc.getUTCDay()) % 7
    const offset = daysUntilSunday === 0 ? 7 : daysUntilSunday

    const sundayDate = new Date(Date.UTC(year, month - 1, day + offset))
    const yyyy = sundayDate.getUTCFullYear()
    const mm = String(sundayDate.getUTCMonth() + 1).padStart(2, '0')
    const dd = String(sundayDate.getUTCDate()).padStart(2, '0')

    return { dateString: `${yyyy}-${mm}-${dd}`, sundayDate }
}

function formatDate(date: Date): string {
    return date.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
    })
}

function escapeHtml(str: unknown): string {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

function generateEmailHtml(
    userName: string,
    orgName: string,
    date: string,
    team: Array<{ role: string; name: string }>
): string {
    const safeUserName = escapeHtml(userName)
    const safeOrgName = escapeHtml(orgName)
    const safeDate = escapeHtml(date)

    const teamRows = team.map(member => `
    <tr>
      <td style="padding: 8px; border-bottom: 1px solid #eee;"><strong>${escapeHtml(member.role)}</strong></td>
      <td style="padding: 8px; border-bottom: 1px solid #eee;">${escapeHtml(member.name)}</td>
    </tr>
  `).join('')

    return `
    <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #ddd; border-radius: 8px; overflow: hidden;">
      <div style="background: #1a1a1a; color: white; padding: 20px; text-align: center;">
        <h1 style="margin: 0; font-size: 24px;">Worship Team Reminder</h1>
        <p style="margin: 5px 0 0; opacity: 0.8;">${safeOrgName}</p>
      </div>
      <div style="padding: 20px; color: #333;">
        <p>Hi <strong>${safeUserName}</strong>,</p>
        <p>This is a friendly reminder that you are scheduled to serve this coming Sunday, <strong>${safeDate}</strong>.</p>
        <h3 style="border-bottom: 2px solid #1a1a1a; padding-bottom: 5px; margin-top: 30px;">This Week's Team</h3>
        <table style="width: 100%; border-collapse: collapse;">
          <thead>
            <tr style="background: #f9f9f9;">
              <th style="text-align: left; padding: 8px;">Role</th>
              <th style="text-align: left; padding: 8px;">Member</th>
            </tr>
          </thead>
          <tbody>
            ${teamRows}
          </tbody>
        </table>
        <p style="margin-top: 30px;">We look forward to seeing you there!</p>
        <p>Blessings, <br>The ${safeOrgName} Team</p>
      </div>
      <div style="background: #f1f1f1; padding: 15px; text-align: center; font-size: 12px; color: #777;">
        Sent via <a href="https://mihn.co.za" style="color: #1a1a1a; text-decoration: none; font-weight: bold;">Music In His Name</a>
      </div>
    </div>
  `
}
