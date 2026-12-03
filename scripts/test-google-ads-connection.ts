import assert from 'node:assert/strict';
import {accessibleGoogleCustomerIds,googleAdsPlatformReady,googleManagerAdvertisers} from '../src/modules/ads/google-ads-discovery.service.js';
import {scopeForGoogleProvider} from '../src/modules/ads/google-oauth.service.js';

assert.equal(scopeForGoogleProvider('google_ads'),'https://www.googleapis.com/auth/adwords');
assert.equal(scopeForGoogleProvider('ga4'),'https://www.googleapis.com/auth/analytics.readonly');
assert.equal(scopeForGoogleProvider('search_console'),'https://www.googleapis.com/auth/webmasters.readonly');
assert.deepEqual(accessibleGoogleCustomerIds({resourceNames:['customers/1234567890','customers/invalid','other/1234567890']}),['1234567890']);
assert.deepEqual(googleManagerAdvertisers({results:[
  {customerClient:{id:'1234567890',status:'ENABLED',manager:false,descriptiveName:'Advertiser',currencyCode:'USD'}},
  {customerClient:{id:'2222222222',status:'ENABLED',manager:true}},
  {customerClient:{id:'3333333333',status:'CANCELED',manager:false}},
]},'9999999999').map(a=>a.customerId),['1234567890']);
const prior=process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
try {
  delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
  assert.equal(googleAdsPlatformReady(),false,'Platform token missing must block account discovery');
  process.env.GOOGLE_ADS_DEVELOPER_TOKEN='offline-fixture';
  assert.equal(googleAdsPlatformReady(),true);
} finally {
  if(prior===undefined) delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
  else process.env.GOOGLE_ADS_DEVELOPER_TOKEN=prior;
}
console.log('PASS Google Ads has a separate OAuth scope and fail-closed platform readiness (no network)');
