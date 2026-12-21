targetScope = 'resourceGroup'

@description('Plats för alla resurser.')
param location string

@description('Namn på App Service-planen.')
@minLength(2)
@maxLength(60)
param planName string

@description('App Service-planens SKU-namn.')
param planSkuName string

@description('App Service-planens nivå.')
param planSkuTier string

@description('Namn på webbappen.')
@minLength(2)
@maxLength(60)
param webAppName string

@description('Linux-runtime för Node.js.')
param nodeFxVersion string

@description('Miljötagg.')
param environment string

@description('Ägartagg.')
param owner string

@description('Namn på Key Vault som lagrar kalenderhemligheten. Själva hemliga värdet sätts ALDRIG via Bicep.')
@minLength(3)
@maxLength(24)
param keyVaultName string

@description('Namn på Key Vault-sekretens för kalenderadressen.')
param keyVaultSecretName string

@description('Namn på Key Vault-sekretens för den hemliga token i Skadevis publika iCal-export. Värdet sätts aldrig via Bicep.')
param calendarExportSecretName string = 'calendar-export-token'

@description('Namn på Key Vault-sekretens för HMAC-hemligheten som gör GA4-transaktions-ID:n stabila men icke-reversibla. Värdet sätts aldrig via Bicep.')
param analyticsTransactionSecretName string = 'analytics-transaction-secret'

@description('Namn på Key Vault-sekretet med dörrkoden. Värdet sätts aldrig via Bicep eller frontend och lämnas endast i bekräftelsemejl till bekräftade gäster.')
param doorCodeSecretName string = 'door-code'

@description('Tabellnamn för bokningsdata. Namnet är ingen hemlighet.')
param bookingTableName string = 'bookingrequests'

@description('Intervall i minuter för schemalagd Stripe-avstämning av betalningar som saknar webhook.')
@minValue(1)
@maxValue(60)
param stripeReconcileIntervalMinutes int = 5

@description('Domän som planeras kopplas; används som tagg och i domänstegen.')
param customDomain string

@description('Rotdomän som ska bindas och 301-omdirigeras till customDomain (www). Tomt = rotdomänen hanteras inte. Kräver A-post mot appens inbound-IP samt TXT asuid i DNS.')
param apexDomain string = ''

@description('Domänaktivering sker i separata deployment-steg: "binding" (hostname utan SSL), "certificate" (gratis hanterat certifikat, kräver verifierad binding), "tlsBinding" (SNI + thumbprint). Managed Certificate kan enligt Microsofts dokumentation utfärdas först EFTER att DNS pekar på appen (manage-custom-dns-migrate-domain) — binda därför hostnames före cutover och certifikatet efter.')
@allowed([
  'disabled'
  'binding'
  'certificate'
  'tlsBinding'
])
param customDomainStage string = 'disabled'

@description('Objekt-ID för användare som ska få rollen Key Vault Secrets Officer (registrera/rotera kalenderhemligheten). Tomt = ingen rolltilldelning. (Ett Entra-objekt-ID är ingen hemlighet; @secure() förhindrar utvärdering i what-if.)')
#disable-next-line secure-secrets-in-params
param secretAdminPrincipalId string = ''

@description('Namn på lagringskontot för bokningsförfrågningar. Tomt = ingen bokningslagring aktiverad ännu (se infra/modules/storage-tables.bicep).')
param bookingStorageAccountName string = ''

@description('Aktiverar Stripe-webhooken. false = /api/stripe/webhook svarar 503 och inga betalningar registreras.')
param enableStripeWebhook bool = false

@description('Aktiverar bokningsförfrågningar i formuläret. Sätts uttryckligen per miljö så att en infra-deployment inte ändrar driftsläget av misstag.')
param enableBookingRequests bool = false

@description('Köar betalnings-, faktura- och betalningslänksmejl till utkorgen. Logic App måste också vara aktiverad för leverans.')
param enableStripeOutbox bool = false

@description('Aktiverar kortbetalningar på gästens betalningssida. false = endast faktura.')
param enableCardCheckout bool = false

@description('Aktiverar Swish-betalningar på gästens betalningssida. false = endast kort och faktura.')
param enableSwishCheckout bool = false

@description('Aktiverar direktbokning med kort på den publika webbplatsen. Standard false: endast bokningsförfrågan/faktura. Kräver ett separat godkänt beslut om Airbnb-risk innan den slås på.')
param enableDirectBooking bool = false

@description('Aktiverar köp av tillval till en befintlig bokning. Standard false: funktionen är avstängd och alla endpoints svarar 503. Kräver uttryckligt godkännande efter godkända tester.')
param enableExistingBookingAddons bool = false

@description('Aktiverar Resend-leveranswebhooken. Sätts först när webhookens signeringshemlighet finns i Key Vault och signaturverifieringen är testad. false = /api/webhooks/resend svarar 404.')
param enableResendWebhook bool = false

@description('Namn på Key Vault-secretet med Resend-webhookens signeringshemlighet. Värdet sätts aldrig via Bicep eller i Git.')
param resendWebhookSecretName string = 'resend-webhook-secret'

@description('Fullständig SecretUri till Resend-webhookens signeringshemlighet, utan versionsnummer. Tomt = ingen referens (webhooken fail-closar).')
param resendWebhookSecretUri string = ''

@description('Stripe-läge som visas i admin och används av den publika appen.')
@allowed([
  'test'
  'live'
])
param stripeMode string = 'test'

@description('Tillåter live-nyckel. Standard false: live-nycklar blockeras.')
param allowStripeLive bool = false

@description('Fullständig SecretUri till Stripes hemliga nyckel, utan versionsnummer. Krävs för Swish. Tomt = fail-closed.')
param stripeSecretUri string = ''

@description('Fullständig SecretUri till Stripe-webhookens hemlighet, utan versionsnummer. Tomt = webhooken saknar hemlighet och fail-closed.')
param stripeWebhookSecretUri string = ''

var tags = {
  Owner: owner
  Environment: environment
  ManagedBy: 'GitHub Actions'
  Domain: customDomain
}

// Appinställningar som hanteras fullständigt av Bicep. LISTAN ERSÄTTER ALLA
// befintliga inställningar vid varje infra-deploy — lägg därför ALDRIG till
// inställningar manuellt i portalen; lägg dem här i stället.
// AIRBNB_ICAL_URL är en Key Vault-referens (utan versionsnummer) så att
// hemligheten kan roteras i Key Vault utan ny deployment, och så att
// upprepade deployments aldrig nollställer den.
// Totalstängning: bokningsinskick aktiveras först när hela kedjan är
// verifierad och godkänd — ändra till '1' via Bicep, aldrig manuellt.
var baseAppSettings = [
  {
    name: 'NODE_ENV'
    value: 'production'
  }
  {
    name: 'AIRBNB_ICAL_URL'
    value: '@Microsoft.KeyVault(SecretUri=${keyVault.properties.vaultUri}secrets/${keyVaultSecretName})'
  }
  {
    name: 'CALENDAR_EXPORT_TOKEN'
    value: '@Microsoft.KeyVault(SecretUri=${keyVault.properties.vaultUri}secrets/${calendarExportSecretName})'
  }
  {
    name: 'ANALYTICS_TRANSACTION_SECRET'
    value: '@Microsoft.KeyVault(SecretUri=${keyVault.properties.vaultUri}secrets/${analyticsTransactionSecretName})'
  }
  {
    name: 'DOOR_CODE'
    value: '@Microsoft.KeyVault(SecretUri=${keyVault.properties.vaultUri}secrets/${doorCodeSecretName})'
  }
  {
    name: 'AZURE_TABLE_NAME'
    value: bookingTableName
  }
  {
    name: 'STRIPE_RECONCILE_INTERVAL_MINUTES'
    value: string(stripeReconcileIntervalMinutes)
  }
  {
    name: 'CALENDAR_SYNC_MONITOR_MINUTES'
    value: '15'
  }
  {
    name: 'DIRECT_BOOKING_MIN_LEAD_HOURS'
    value: '0'
  }
  {
    name: 'BOOKING_REQUESTS_ENABLED'
    value: enableBookingRequests ? '1' : '0'
  }
  {
    name: 'PUBLIC_BASE_URL'
    value: 'https://${customDomain}'
  }
  {
    name: 'STRIPE_WEBHOOK_ENABLED'
    value: enableStripeWebhook ? '1' : '0'
  }
  {
    name: 'STRIPE_ENABLED'
    value: (enableCardCheckout || enableSwishCheckout) ? '1' : '0'
  }
  {
    name: 'STRIPE_CARD_ENABLED'
    value: enableCardCheckout ? '1' : '0'
  }
  {
    name: 'STRIPE_SWISH_ENABLED'
    value: enableSwishCheckout ? '1' : '0'
  }
  {
    name: 'STRIPE_MODE'
    value: stripeMode
  }
  {
    name: 'STRIPE_ALLOW_LIVE'
    value: allowStripeLive ? '1' : '0'
  }
  {
    name: 'STRIPE_OUTBOX_ENABLED'
    value: enableStripeOutbox ? '1' : '0'
  }
  {
    name: 'DIRECT_BOOKING_ENABLED'
    value: enableDirectBooking ? '1' : '0'
  }
  {
    name: 'DIRECT_BOOKING_ALLOW_LIVE'
    value: enableDirectBooking ? '1' : '0'
  }
  {
    name: 'EXISTING_BOOKING_ADDONS_ENABLED'
    value: enableExistingBookingAddons ? '1' : '0'
  }
  {
    name: 'EXISTING_BOOKING_ADDONS_ALLOW_LIVE'
    value: enableExistingBookingAddons ? '1' : '0'
  }
  {
    name: 'RESEND_WEBHOOK_ENABLED'
    value: enableResendWebhook ? '1' : '0'
  }
]

// Lagringskontots NAMN är ingen hemlighet — autentisering sker med webbappens
// managed identity (Entra), aldrig nycklar.
var bookingSettings = !empty(bookingStorageAccountName)
  ? [
      {
        name: 'AZURE_STORAGE_ACCOUNT_NAME'
        value: bookingStorageAccountName
      }
    ]
  : []

var appSettings = concat(
  baseAppSettings,
  bookingSettings,
  enableResendWebhook && !empty(resendWebhookSecretUri) ? [
    {
      name: 'RESEND_WEBHOOK_SECRET'
      value: '@Microsoft.KeyVault(SecretUri=${resendWebhookSecretUri})'
    }
  ] : enableResendWebhook ? [
    {
      name: 'RESEND_WEBHOOK_SECRET'
      value: '@Microsoft.KeyVault(SecretUri=${keyVault.properties.vaultUri}secrets/${resendWebhookSecretName})'
    }
  ] : [],
  enableStripeWebhook && !empty(stripeWebhookSecretUri) ? [
    {
      name: 'STRIPE_WEBHOOK_SECRET'
      value: '@Microsoft.KeyVault(SecretUri=${stripeWebhookSecretUri})'
    }
  ] : [],
  (enableCardCheckout || enableSwishCheckout) && !empty(stripeSecretUri) ? [
    {
      name: 'STRIPE_SECRET_KEY'
      value: '@Microsoft.KeyVault(SecretUri=${stripeSecretUri})'
    }
  ] : []
)

resource keyVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: keyVaultName
  location: location
  tags: tags
  properties: {
    tenantId: subscription().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    enableSoftDelete: true
    enablePurgeProtection: true
    accessPolicies: []
  }
}

resource plan 'Microsoft.Web/serverFarms@2024-11-01' = {
  name: planName
  location: location
  tags: tags
  sku: {
    name: planSkuName
    tier: planSkuTier
    capacity: 1
  }
  properties: {
    reserved: true
    perSiteScaling: false
  }
}

resource webApp 'Microsoft.Web/sites@2024-11-01' = {
  name: webAppName
  location: location
  tags: tags
  kind: 'app,linux'
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      linuxFxVersion: nodeFxVersion
      alwaysOn: true
      http20Enabled: true
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      healthCheckPath: '/robots.txt'
      appSettings: appSettings
    }
  }
}

// Ger webbappens systemidentitet läsbehörighet till Key Vault-hemligheter.
// (Roll-ID = inbyggda rollen "Key Vault Secrets User".)
resource keyVaultSecretsUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(keyVault.id, 'key-vault-secrets-user')
  scope: keyVault
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '4633458b-17de-408a-b874-0445c86b69e6')
    principalId: webApp.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

// Ger den angivna användaren rätt att registrera/rotera kalenderhemligheten.
// (Roll-ID = inbyggda rollen "Key Vault Secrets Officer".)
resource keyVaultSecretsOfficer 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(secretAdminPrincipalId)) {
  name: guid(keyVault.id, 'key-vault-secrets-officer')
  scope: keyVault
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7')
    principalId: secretAdminPrincipalId
    principalType: 'User'
  }
}

// Steg 2: hostname-binding UTAN SSL — verifierar och registrerar domänen
// på webbappen. Kräver CNAME (www) respektive A + TXT asuid (apex) i DNS.
resource domainBinding 'Microsoft.Web/sites/hostNameBindings@2024-11-01' = if (customDomainStage != 'disabled') {
  parent: webApp
  name: customDomain
  properties: {
    hostNameType: 'Verified'
    sslState: customDomainStage == 'tlsBinding' ? 'SniEnabled' : 'Disabled'
    thumbprint: customDomainStage == 'tlsBinding' ? managedCertificate!.properties.thumbprint : null
  }
}

// Steg 2b: hostname-binding för rotdomänen (samma steg som www).
resource apexDomainBinding 'Microsoft.Web/sites/hostNameBindings@2024-11-01' = if (customDomainStage != 'disabled' && !empty(apexDomain)) {
  parent: webApp
  name: apexDomain
  properties: {
    hostNameType: 'Verified'
    sslState: customDomainStage == 'tlsBinding' ? 'SniEnabled' : 'Disabled'
    thumbprint: customDomainStage == 'tlsBinding' ? managedCertificateApex!.properties.thumbprint : null
  }
}

// Steg 3: gratis App Service Managed Certificate. Kräver att hostname-
// bindningen är verifierad (steg 'binding' i ett tidigare deployment) och
// att TXT-posten asuid.<domän> finns i DNS. Följ därför steg-ordningen —
// hoppa inte direkt till 'certificate' eller 'tlsBinding' från 'disabled'.
// OBS: enligt Microsofts migreringsdokumentation kan managed certificate för
// en aktiv domän utfärdas först efter att DNS pekar på appen. För att undvika
// HTTPS-avbrott vid cutover: bind hostnames före cutover och ladda upp ett
// eget PFX-certifikat som binds med SNI (manuellt steg), eller acceptera en
// kort HTTPS-lucka mellan cutover och certifikatutfärdande.
resource managedCertificate 'Microsoft.Web/certificates@2024-11-01' = if (customDomainStage == 'certificate' || customDomainStage == 'tlsBinding') {
  name: '${webAppName}-managed-cert'
  location: location
  tags: tags
  properties: {
    serverFarmId: plan.id
    canonicalName: customDomain
    domainValidationMethod: 'dns-txt-token'
  }
}

// Steg 3b: motsvarande managed certificate för rotdomänen.
resource managedCertificateApex 'Microsoft.Web/certificates@2024-11-01' = if ((customDomainStage == 'certificate' || customDomainStage == 'tlsBinding') && !empty(apexDomain)) {
  name: '${webAppName}-managed-cert-apex'
  location: location
  tags: tags
  properties: {
    serverFarmId: plan.id
    canonicalName: apexDomain
    domainValidationMethod: 'dns-txt-token'
  }
}

output webAppId string = webApp.id
output defaultHostname string = webApp.properties.defaultHostName
output keyVaultName string = keyVault.name
output webAppPrincipalId string = webApp.identity.principalId
