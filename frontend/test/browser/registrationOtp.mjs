// All auth requests are intercepted. No real account or email is used.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const output = process.env.TEST_ARTIFACT_DIR || fileURLToPath(new URL('../../../artifacts/registration-otp/', import.meta.url))
await mkdir(output, { recursive:true })
const browser = await chromium.launch({ channel:'chrome',headless:true })
const context = await browser.newContext({ viewport:{width:1366,height:900} })
const page = await context.newPage()
const errors=[];page.on('pageerror',error=>errors.push(error.message))
const units = Array.from({ length: 8 }, (_, index) => ({ id: String(10 + index), unitNumber: String(305 + index) }))
const notice = { version: 'fixture-version', sections: [{ heading:'Purpose', text:'Verify registration.' }] }
const proofImage = await page.evaluate(() => {
 const canvas = document.createElement('canvas')
 canvas.width = 700
 canvas.height = 440
 const context = canvas.getContext('2d')
 context.fillStyle = '#dbeafe'
 context.fillRect(0, 0, 700, 440)
 context.fillStyle = '#1e3a5f'
 context.font = 'bold 34px sans-serif'
 context.fillText('Sample ID image', 44, 72)
 context.fillStyle = '#93aeca'
 context.fillRect(44, 112, 178, 235)
 context.fillRect(270, 126, 300, 20)
 context.fillRect(270, 180, 240, 16)
 context.fillRect(270, 232, 270, 16)
 return canvas.toDataURL('image/png').split(',')[1]
})
const proof = { name:'test.png', mimeType:'image/png', buffer:Buffer.from(proofImage, 'base64') }
let state
function reset(mode='normal'){state={mode,requests:[],sent:0,verified:false,completed:0}}
const json=(route,data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)})
await context.route('**/api/**',async route=>{
 const req=route.request(),path=new URL(req.url()).pathname
 if(path==='/api/auth/register/privacy-notice')return json(route,{notice})
 const body=path==='/api/auth/register' ? req.postData() : req.postDataJSON()
 state.requests.push({path,body})
 if(path==='/api/auth/register/send-otp'){
  assert.equal('password' in body,false);assert.equal('firstName' in body,false)
  if(state.mode==='mail-fail')return json(route,{message:'We could not send your code. Check your email address or try again later.'},503)
  if(state.mode==='duplicate')return json(route,{message:'This email is already registered. Sign in or reset your password.'},409)
  if(state.mode==='already-sent')return json(route,{challengeId:'75dc4fd6-903f-483a-8100-9fbedb23bc84',alreadySent:true,retryAfterSeconds:42,expiresAt:new Date(Date.now()+500000).toISOString()})
  state.sent++;return json(route,{expiresAt:new Date(Date.now()+600000).toISOString(),challengeId:state.sent===1?'75dc4fd6-903f-483a-8100-9fbedb23bc84':'1e35998b-7231-45e6-8817-681768b0cdb7',retryAfterSeconds:60})
 }
 if(path==='/api/auth/register/verify-otp'){
  if(body.otp!=='012345')return json(route,{message:'Incorrect code. 4 attempts remaining.'},400)
  state.verified=true;return json(route,{registrationToken:'t'.repeat(43),expiresAt:new Date(Date.now()+(state.mode==='expired'? -1000:600000)).toISOString(),units})
 }
 if(path==='/api/auth/register'){
  assert.equal(state.verified,true)
  const field = name => body.match(new RegExp('name="' + name + '"\\r\\n\\r\\n([^\\r\\n]*)'))?.[1]
  assert.equal(field('registrationToken'),'t'.repeat(43));assert.equal(field('email'),'resident@example.invalid');assert.equal(field('requestedUnitId'),'10')
  assert.equal(field('proofType'),'ID');assert.equal(field('privacyAcknowledged'),'true');assert.equal(field('privacyNoticeVersion'),notice.version)
  assert.match(body,/name="proof"; filename="test.png"/)
  if(state.mode==='stale-grant')return json(route,{message:'Verify your email before creating an account. Your verification may have expired.'},403)
  state.completed++;return json(route,{user:{email:field('email'),approvalStatus:'PENDING',emailVerified:true}},201)
 }
 throw new Error(`Unexpected API call ${path}`)
})
async function load(){await page.evaluate(()=>{try{sessionStorage.removeItem('condo_registration_verification')}catch{}});await page.goto(process.env.FRONTEND_URL||'http://localhost:5173/register');await page.getByLabel('Email address',{exact:true}).waitFor()}
async function send(){await page.getByLabel('Email address',{exact:true}).fill('Resident@Example.Invalid');await page.getByRole('button',{name:'Send verification code',exact:true}).click();await page.getByLabel('Verification code',{exact:true}).waitFor()}
async function verify(){await page.getByLabel('Verification code',{exact:true}).fill('012345');await page.getByRole('button',{name:'Verify email',exact:true}).click();await page.getByLabel('First name',{exact:true}).waitFor()}
async function fillDetails(){
 await page.getByLabel('First name',{exact:true}).fill('Jane');await page.getByLabel('Last name',{exact:true}).fill('Doe');await page.getByLabel('MI (optional)',{exact:true}).fill('JP.');await page.getByRole('combobox',{name:'Requested unit'}).click();await page.getByRole('option',{name:'Unit 305',exact:true}).click();await page.getByLabel('Password',{exact:true}).fill('StrongPass7!xy');await page.getByLabel('Confirm password',{exact:true}).fill('StrongPass7!xy')
 await page.getByLabel('Proof type').selectOption('ID');await page.getByLabel('Proof file').setInputFiles(proof)
 const checkbox = page.getByRole('checkbox',{name:'I have read the Data Privacy Notice'})
 assert.equal(await checkbox.isChecked(),false)
 assert.equal(await page.getByRole('button',{name:'Create account',exact:true}).isDisabled(),true)
 await checkbox.check()
}

async function checkIdPreview(viewport, closeWithEscape = false) {
 const trigger = page.getByRole('button', { name: 'View uploaded ID', exact: true })
 const requestCount = state.requests.length
 await trigger.click()
 const dialog = page.getByRole('dialog', { name: 'Uploaded ID', exact: true })
 await dialog.waitFor()
 const image = dialog.getByRole('img', { name: 'Selected ID image', exact: true })
 const blob = await image.evaluate(async element => { await element.decode(); return element.src })
 assert.match(blob, /^blob:/)
 await dialog.getByText(proof.name, { exact: true }).waitFor()
 const fitsViewport = await dialog.evaluate(element => {
  const { top, right, bottom, left } = element.getBoundingClientRect()
  return top >= 0 && left >= 0 && right <= innerWidth && bottom <= innerHeight
 })
 assert.equal(fitsViewport, true)
 await page.screenshot({ path: `${output}/id-preview-${viewport}.png` })
 if (closeWithEscape) await page.keyboard.press('Escape')
 else await dialog.getByRole('button', { name: 'Close ID preview', exact: true }).click()
 await page.getByText('Uploaded ID', { exact: true }).waitFor({ state: 'detached' })
 assert.equal(await trigger.evaluate(element => document.activeElement === element), true)
 assert.equal(await page.evaluate(async url => { try { await fetch(url); return false } catch { return true } }, blob), true)
 assert.equal(state.requests.length, requestCount, 'The ID preview must stay in the browser')
}
try{
 reset();await load();assert.equal(await page.getByLabel('Password',{exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'Create account',exact:true}).count(),0)
 assert.equal(await page.getByRole('link',{name:'Data Privacy Notice',exact:true}).count(),0)
 await page.screenshot({path:`${output}/email-desktop.png`});await send();assert.equal(state.completed,0);assert.equal(await page.getByRole('button',{name:/Resend in/}).isDisabled(),true)
 await page.getByLabel('Verification code',{exact:true}).fill('111111');await page.getByRole('button',{name:'Verify email',exact:true}).click();await page.getByRole('alert').filter({hasText:'Incorrect code.'}).waitFor();assert.equal(await page.getByLabel('First name',{exact:true}).count(),0)
 await page.screenshot({path:`${output}/otp-desktop.png`});await verify();assert.equal(state.completed,0)
 await page.getByRole('link',{name:'Data Privacy Notice',exact:true}).click();await page.getByText('Verify registration.',{exact:true}).waitFor()
 await page.getByRole('dialog',{name:'Data Privacy Notice'}).getByRole('button',{name:'Close'}).click()
 assert.equal(await page.getByRole('checkbox',{name:'I have read the Data Privacy Notice'}).isChecked(),false)
 const picker = page.getByRole('combobox', { name: 'Requested unit' })
 await picker.press('ArrowDown')
 const list = page.getByRole('listbox', { name: 'Requested unit' })
 assert.equal(await list.evaluate(el => el.clientHeight / el.firstElementChild.offsetHeight), 5)
 assert.equal(await list.getByRole('option').count(), units.length)
 await picker.press('End')
 await picker.press('Enter')
 assert.equal(await picker.innerText(), 'Unit 312')
 assert.equal(await list.count(), 0)
  const previewButton = page.getByRole('button', { name: 'View uploaded ID', exact: true })
  assert.equal(await previewButton.count(), 0)
  await page.getByLabel('Proof type').selectOption('DOCUMENT')
  await page.getByLabel('Proof file').setInputFiles(proof)
  assert.equal(await previewButton.count(), 0)
 await fillDetails()
  await checkIdPreview('desktop', true)
  await page.getByLabel('Proof file').setInputFiles({ ...proof, name: 'broken.png', buffer: Buffer.from('not an image') })
  await previewButton.click()
  const brokenPreview = page.getByRole('dialog', { name: 'Uploaded ID', exact: true })
  await brokenPreview.getByRole('alert').filter({ hasText: 'This image could not be opened.' }).waitFor()
  await brokenPreview.getByRole('button', { name: 'Close ID preview', exact: true }).click()
  await page.getByLabel('Proof file').setInputFiles(proof)
 assert.equal(await page.getByLabel('First name',{exact:true}).getAttribute('maxlength'),'100');assert.equal(await page.getByLabel('Last name',{exact:true}).getAttribute('maxlength'),'100')
 await page.screenshot({path:`${output}/details-desktop.png`});await page.getByRole('button',{name:'Create account',exact:true}).click();await page.getByRole('heading',{name:'Account awaiting approval'}).waitFor();assert.equal(state.completed,1);assert.equal(await page.getByRole('link',{name:'Verify by email'}).count(),0)
 console.log('PASS email-first signup, OTP errors/cooldown, name/password form and Admin-approval confirmation')

 reset();await load();await send();await verify();await fillDetails();await page.getByRole('button',{name:'Change email',exact:true}).click();await page.getByLabel('Email address',{exact:true}).waitFor();assert.equal(await page.getByLabel('Password',{exact:true}).count(),0);assert.equal(state.completed,0)
 await page.reload();await page.getByLabel('Email address',{exact:true}).waitFor();assert.equal(await page.getByLabel('First name',{exact:true}).count(),0)
 console.log('PASS changing email discards proof and password; reload starts with verification')

 reset();await load();await send();const sendsBefore=state.sent
 const stored=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('condo_registration_verification')))
 assert.equal(stored.email,'resident@example.invalid');assert.equal('otp' in stored,false);assert.equal('password' in stored,false);assert.equal('registrationToken' in stored,false)
 await page.reload();await page.getByLabel('Verification code',{exact:true}).waitFor();assert.equal(state.sent,sendsBefore)
 await page.getByRole('link',{name:'Back to sign in',exact:true}).click();await page.waitForURL('**/login');await page.goBack();await page.getByLabel('Verification code',{exact:true}).waitFor()
 assert.equal(state.sent,sendsBefore);assert.equal(await page.getByRole('button',{name:/Resend in/}).isDisabled(),true)
 await verify();assert.equal(await page.evaluate(()=>sessionStorage.getItem('condo_registration_verification')),null)
 console.log('PASS refresh and browser Back restore the existing OTP challenge without sending another email')

 reset('already-sent');await load();await send();assert.equal(state.sent,0);assert.equal(await page.getByRole('alert').count(),0);assert.equal(await page.getByRole('button',{name:/Resend in/}).isDisabled(),true);await page.getByRole('status').filter({hasText:'Your previous code is still active.'}).waitFor();await verify()
 console.log('PASS a cooldown response proceeds to code entry using the already-sent code')


 for(const [mode,message] of [['mail-fail','We could not send your code.'],['duplicate','This email is already registered.']]){
  reset(mode);await load();await page.getByLabel('Email address',{exact:true}).fill('resident@example.invalid');await page.getByRole('button',{name:'Send verification code',exact:true}).click();await page.getByRole('alert').filter({hasText:message}).waitFor();assert.equal(await page.getByLabel('Verification code',{exact:true}).count(),0);assert.equal(state.completed,0)
 }
 reset('expired');await load();await send();await verify();await page.getByRole('alert').filter({hasText:'Email verification expired.'}).waitFor();assert.equal(await page.getByRole('button',{name:'Create account',exact:true}).isDisabled(),true)
 reset('stale-grant');await load();await send();await verify();await fillDetails();await page.getByRole('button',{name:'Create account',exact:true}).click();await page.getByRole('button',{name:'Verify email again',exact:true}).waitFor();assert.equal(state.completed,0);assert.equal(await page.getByRole('button',{name:'Create account',exact:true}).isDisabled(),true)
 console.log('PASS delivery failures, duplicate email, expired proofs and stale server rejection fail closed')


 await page.setViewportSize({width:390,height:844});reset();await load();await page.screenshot({path:`${output}/email-mobile.png`});await send();await page.screenshot({path:`${output}/otp-mobile.png`});await verify();await fillDetails();await page.screenshot({path:`${output}/details-mobile.png`,fullPage:true});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  await checkIdPreview('mobile')
 await page.getByRole('button',{name:'Create account',exact:true}).click();await page.getByRole('heading',{name:'Account awaiting approval'}).waitFor()
 assert.deepEqual(errors,[]);console.log('All mocked registration browser checks passed, including mobile. No real emails or accounts created.')
}finally{await browser.close()}
