import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { loginScryptedClient, connectScryptedClient } from '@scrypted/client';
// The SDK prints its session token via console.log during initialization.
console.log = () => {};

const file = '../local-login';
const baseUrl = 'http://127.0.0.1:11080/';
for (let i=0; ; i++) {
    try {
        const response = await fetch(baseUrl + 'login');
        const state = await response.json();
        if (state.hasLogin && !existsSync(file)) throw Error('Existing installation detected.');
        break;
    } catch (e) {
        if (i > 45 || !e.cause) throw e;
        await sleep(1000);
    }
}
if (!existsSync(file)) writeFileSync(file, randomBytes(24).toString('base64url'), {mode:0o600, flag:'wx'});
const login = {baseUrl, username:'petguard', password:readFileSync(file, 'utf8')};
const result = await loginScryptedClient(login);
if (result.error) throw Error('Scrypted local login failed.');
console.info('Local Scrypted account ready.');
const sdk = await connectScryptedClient({...login, pluginId:'@scrypted/core', direct:false, local:false});
if (!sdk.systemManager.getDeviceByName('Arlo Camera Plugin')) {
    const install = await fetch(baseUrl+'web/component/script/install/@scrypted/arlo/0.13.10',
        {method:'POST', headers:{authorization:result.authorization}});
    if (!install.ok) throw Error('Arlo installation returned ' + install.status);
    console.info('Installed Arlo Camera Plugin.');
}
sdk.disconnect();
process.exit(0);
