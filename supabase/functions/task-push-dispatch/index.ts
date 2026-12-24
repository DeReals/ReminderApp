import { createClient } from 'npm:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

type Task = {
  id: string
  user_id: string
  title: string
  due_at: string
  updated_at: string
}

type PushSubscription = {
  user_id: string
  endpoint: string
  p256dh: string
  auth: string
  created_at: string
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: corsHeaders })

  const cronSecret = Deno.env.get('TASK_PUSH_CRON_SECRET')
  const authorization = request.headers.get('Authorization')
  if (!cronSecret || authorization !== `Bearer ${cronSecret}`) {
    return new Response('Unauthorized', { status: 401, headers: corsHeaders })
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const vapidPublicKey = Deno.env.get('VAPID_PUBLIC_KEY')
  const vapidPrivateKey = Deno.env.get('VAPID_PRIVATE_KEY')
  const vapidSubject = Deno.env.get('VAPID_SUBJECT')
  if (!supabaseUrl || !serviceRoleKey || !vapidPublicKey || !vapidPrivateKey || !vapidSubject) {
    console.error('Task push notifications are not configured.')
    return new Response('Task push notifications are not configured.', { status: 503, headers: corsHeaders })
  }

  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey)
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } })
  const { data: subscriptions, error: subscriptionsError } = await admin
    .from('task_push_subscriptions')
    .select('user_id,endpoint,p256dh,auth,created_at')
  if (subscriptionsError) {
    console.error('Could not load task push subscriptions:', subscriptionsError.message)
    return new Response('Could not load task push subscriptions.', { status: 503, headers: corsHeaders })
  }
  if (!subscriptions?.length) {
    return Response.json({ delivered: 0 }, { headers: corsHeaders })
  }

  const userIds = [...new Set(subscriptions.map((subscription) => subscription.user_id))]
  const { data: tasks, error: tasksError } = await admin
    .from('tasks')
    .select('id,user_id,title,due_at,updated_at')
    .in('user_id', userIds)
    .is('completed_at', null)
    .not('due_at', 'is', null)
    .lte('due_at', new Date().toISOString())
    .order('due_at', { ascending: true })
    .limit(1000)
  if (tasksError) {
    console.error('Could not load due tasks:', tasksError.message)
    return new Response('Could not load due tasks.', { status: 503, headers: corsHeaders })
  }

  const subscriptionsByUser = new Map<string, PushSubscription[]>()
  for (const subscription of subscriptions as PushSubscription[]) {
    const userSubscriptions = subscriptionsByUser.get(subscription.user_id) ?? []
    userSubscriptions.push(subscription)
    subscriptionsByUser.set(subscription.user_id, userSubscriptions)
  }

  let delivered = 0
  let failed = 0
  for (const task of (tasks ?? []) as Task[]) {
    for (const subscription of subscriptionsByUser.get(task.user_id) ?? []) {
      const subscribedAt = new Date(subscription.created_at)
      if (new Date(task.due_at) < subscribedAt && new Date(task.updated_at) < subscribedAt) continue
      const { data: deliveryId, error: claimError } = await admin.rpc('claim_task_push_delivery', {
        p_task_id: task.id,
        p_due_at: task.due_at,
        p_endpoint: subscription.endpoint,
      })
      if (claimError) {
        console.error('Could not claim task push delivery:', claimError.message)
        failed++
        continue
      }
      if (!deliveryId) continue

      let statusCode: number | undefined
      let errorMessage = ''
      try {
        await webpush.sendNotification({
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        }, JSON.stringify({
          title: 'Task due',
          body: task.title,
          tag: `daymark-task-${task.id}-${new Date(task.due_at).getTime()}`,
          url: '/',
        }), { TTL: 86_400 })
      } catch (deliveryError) {
        statusCode = typeof deliveryError === 'object' && deliveryError !== null && 'statusCode' in deliveryError
          ? Number(deliveryError.statusCode)
          : undefined
        errorMessage = deliveryError instanceof Error ? deliveryError.message : String(deliveryError)
      }

      const sent = !errorMessage
      const { error: updateError } = await admin.from('task_push_deliveries')
        .update({
          status: sent ? 'sent' : 'failed',
          delivered_at: sent ? new Date().toISOString() : null,
          error_message: errorMessage.slice(0, 500) || null,
        })
        .eq('id', deliveryId)
      if (updateError) {
        console.error('Could not record task push delivery:', updateError.message)
        failed++
        continue
      }
      if (sent) {
        delivered++
      } else {
        failed++
        if (statusCode === 404 || statusCode === 410) {
          const { error: deleteError } = await admin.from('task_push_subscriptions')
            .delete().eq('endpoint', subscription.endpoint)
          if (deleteError) console.error('Could not remove expired push subscription:', deleteError.message)
        } else {
          console.error('Task push delivery failed:', errorMessage)
        }
      }
    }
  }

  return Response.json({ delivered, failed }, { headers: corsHeaders })
})
