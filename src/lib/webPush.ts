export function decodeVapidPublicKey(value: string) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0))
}

export function serializePushSubscription(subscription: PushSubscription, userId: string) {
  const json = subscription.toJSON()
  if (!json.keys?.p256dh || !json.keys.auth) {
    throw new Error('The browser did not provide the encryption keys needed for push notifications.')
  }

  return {
    user_id: userId,
    endpoint: subscription.endpoint,
    p256dh: json.keys.p256dh,
    auth: json.keys.auth,
  }
}
