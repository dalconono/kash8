const { SENDBLUE_API_KEY: key, SENDBLUE_API_SECRET: secret, SENDBLUE_NUMBER: fromNumber,
  KASH8_WEB_ORIGIN: origin, SENDBLUE_TESTER: tester } = process.env
const action = process.argv[2]

if (!key || !secret || !/^\+[1-9]\d{7,14}$/.test(fromNumber ?? '') ||
    !['publish', 'status', 'share-test'].includes(action)) {
  throw new Error('Set the Sendblue server credentials and number, then specify publish, status or share-test.')
}
const base = 'https://api.sendblue.com/api/v2/contact-sharing'
const headers = { 'sb-api-key-id': key, 'sb-api-secret-key': secret, 'Content-Type': 'application/json' }
async function call(path, method = 'GET', body) {
  const response = await fetch(base + path, { method, headers, body: JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(12_000) })
  if (!response.ok) throw new Error('Sendblue profile request returned HTTP ' + response.status)
  return (await response.json()).data
}
const status = () => call('/state?fromNumber=' + encodeURIComponent(fromNumber))
if (action === 'publish') {
  const photo = new URL('/kash8-logo.png', origin)
  if (photo.protocol !== 'https:') throw new Error('Configure a public HTTPS Kash8 web origin.')
  const image = await fetch(photo, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
  if (!image.ok || !image.headers.get('content-type')?.startsWith('image/png')) {
    throw new Error('Deploy the logo asset to the configured Kash8 web origin first.')
  }
  await image.body.cancel()
  await call('/profile', 'POST', { fromNumber, firstName: 'Kash8', lastName: '', photoUrl: photo.href })
  console.log('Profile update accepted. Check status before sharing.')
} else if (action === 'share-test') {
  if (!/^\+[1-9]\d{7,14}$/.test(tester ?? '')) throw new Error('Configure the verified test number.')
  if ((await status()).publishRecordPresent !== true) throw new Error('The sender profile is still awaiting publication.')
  const result = await call('/share', 'POST', { fromNumber, toNumber: tester })
  console.log(result.requested ? 'Profile share requested for the test chat.' : 'No new profile share was requested.')
} else {
  const profile = await status()
  console.log({ displayName: profile.displayName, hasPhoto: profile.hasPhoto,
    publishRecordPresent: profile.publishRecordPresent })
}
