// Region data for Settings > Region: countries, display currencies, time zones
// and the small rule sets that depend on the country. Pure data and pure
// helpers only (no React Native imports), so it is host-testable.

// ISO 3166-1 alpha-2 code (plus XK, Kosovo) | English name | ISO 4217 currency | calling code
const COUNTRY_TABLE = `
AD|Andorra|EUR|376
AE|United Arab Emirates|AED|971
AF|Afghanistan|AFN|93
AG|Antigua and Barbuda|XCD|1
AI|Anguilla|XCD|1
AL|Albania|ALL|355
AM|Armenia|AMD|374
AO|Angola|AOA|244
AQ|Antarctica|USD|672
AR|Argentina|ARS|54
AS|American Samoa|USD|1
AT|Austria|EUR|43
AU|Australia|AUD|61
AW|Aruba|AWG|297
AX|Åland Islands|EUR|358
AZ|Azerbaijan|AZN|994
BA|Bosnia and Herzegovina|BAM|387
BB|Barbados|BBD|1
BD|Bangladesh|BDT|880
BE|Belgium|EUR|32
BF|Burkina Faso|XOF|226
BG|Bulgaria|EUR|359
BH|Bahrain|BHD|973
BI|Burundi|BIF|257
BJ|Benin|XOF|229
BL|Saint Barthélemy|EUR|590
BM|Bermuda|BMD|1
BN|Brunei|BND|673
BO|Bolivia|BOB|591
BQ|Caribbean Netherlands|USD|599
BR|Brazil|BRL|55
BS|Bahamas|BSD|1
BT|Bhutan|BTN|975
BV|Bouvet Island|NOK|47
BW|Botswana|BWP|267
BY|Belarus|BYN|375
BZ|Belize|BZD|501
CA|Canada|CAD|1
CC|Cocos (Keeling) Islands|AUD|61
CD|Congo (DRC)|CDF|243
CF|Central African Republic|XAF|236
CG|Congo|XAF|242
CH|Switzerland|CHF|41
CI|Côte d'Ivoire|XOF|225
CK|Cook Islands|NZD|682
CL|Chile|CLP|56
CM|Cameroon|XAF|237
CN|China|CNY|86
CO|Colombia|COP|57
CR|Costa Rica|CRC|506
CU|Cuba|CUP|53
CV|Cape Verde|CVE|238
CW|Curaçao|ANG|599
CX|Christmas Island|AUD|61
CY|Cyprus|EUR|357
CZ|Czechia|CZK|420
DE|Germany|EUR|49
DJ|Djibouti|DJF|253
DK|Denmark|DKK|45
DM|Dominica|XCD|1
DO|Dominican Republic|DOP|1
DZ|Algeria|DZD|213
EC|Ecuador|USD|593
EE|Estonia|EUR|372
EG|Egypt|EGP|20
EH|Western Sahara|MAD|212
ER|Eritrea|ERN|291
ES|Spain|EUR|34
ET|Ethiopia|ETB|251
FI|Finland|EUR|358
FJ|Fiji|FJD|679
FK|Falkland Islands|FKP|500
FM|Micronesia|USD|691
FO|Faroe Islands|DKK|298
FR|France|EUR|33
GA|Gabon|XAF|241
GB|United Kingdom|GBP|44
GD|Grenada|XCD|1
GE|Georgia|GEL|995
GF|French Guiana|EUR|594
GG|Guernsey|GBP|44
GH|Ghana|GHS|233
GI|Gibraltar|GIP|350
GL|Greenland|DKK|299
GM|Gambia|GMD|220
GN|Guinea|GNF|224
GP|Guadeloupe|EUR|590
GQ|Equatorial Guinea|XAF|240
GR|Greece|EUR|30
GS|South Georgia and the South Sandwich Islands|GBP|500
GT|Guatemala|GTQ|502
GU|Guam|USD|1
GW|Guinea-Bissau|XOF|245
GY|Guyana|GYD|592
HK|Hong Kong|HKD|852
HM|Heard Island and McDonald Islands|AUD|672
HN|Honduras|HNL|504
HR|Croatia|EUR|385
HT|Haiti|HTG|509
HU|Hungary|HUF|36
ID|Indonesia|IDR|62
IE|Ireland|EUR|353
IL|Israel|ILS|972
IM|Isle of Man|GBP|44
IN|India|INR|91
IO|British Indian Ocean Territory|USD|246
IQ|Iraq|IQD|964
IR|Iran|IRR|98
IS|Iceland|ISK|354
IT|Italy|EUR|39
JE|Jersey|GBP|44
JM|Jamaica|JMD|1
JO|Jordan|JOD|962
JP|Japan|JPY|81
KE|Kenya|KES|254
KG|Kyrgyzstan|KGS|996
KH|Cambodia|KHR|855
KI|Kiribati|AUD|686
KM|Comoros|KMF|269
KN|Saint Kitts and Nevis|XCD|1
KP|North Korea|KPW|850
KR|South Korea|KRW|82
KW|Kuwait|KWD|965
KY|Cayman Islands|KYD|1
KZ|Kazakhstan|KZT|7
LA|Laos|LAK|856
LB|Lebanon|LBP|961
LC|Saint Lucia|XCD|1
LI|Liechtenstein|CHF|423
LK|Sri Lanka|LKR|94
LR|Liberia|LRD|231
LS|Lesotho|LSL|266
LT|Lithuania|EUR|370
LU|Luxembourg|EUR|352
LV|Latvia|EUR|371
LY|Libya|LYD|218
MA|Morocco|MAD|212
MC|Monaco|EUR|377
MD|Moldova|MDL|373
ME|Montenegro|EUR|382
MF|Saint Martin|EUR|590
MG|Madagascar|MGA|261
MH|Marshall Islands|USD|692
MK|North Macedonia|MKD|389
ML|Mali|XOF|223
MM|Myanmar|MMK|95
MN|Mongolia|MNT|976
MO|Macao|MOP|853
MP|Northern Mariana Islands|USD|1
MQ|Martinique|EUR|596
MR|Mauritania|MRU|222
MS|Montserrat|XCD|1
MT|Malta|EUR|356
MU|Mauritius|MUR|230
MV|Maldives|MVR|960
MW|Malawi|MWK|265
MX|Mexico|MXN|52
MY|Malaysia|MYR|60
MZ|Mozambique|MZN|258
NA|Namibia|NAD|264
NC|New Caledonia|XPF|687
NE|Niger|XOF|227
NF|Norfolk Island|AUD|672
NG|Nigeria|NGN|234
NI|Nicaragua|NIO|505
NL|Netherlands|EUR|31
NO|Norway|NOK|47
NP|Nepal|NPR|977
NR|Nauru|AUD|674
NU|Niue|NZD|683
NZ|New Zealand|NZD|64
OM|Oman|OMR|968
PA|Panama|USD|507
PE|Peru|PEN|51
PF|French Polynesia|XPF|689
PG|Papua New Guinea|PGK|675
PH|Philippines|PHP|63
PK|Pakistan|PKR|92
PL|Poland|PLN|48
PM|Saint Pierre and Miquelon|EUR|508
PN|Pitcairn Islands|NZD|64
PR|Puerto Rico|USD|1
PS|Palestine|ILS|970
PT|Portugal|EUR|351
PW|Palau|USD|680
PY|Paraguay|PYG|595
QA|Qatar|QAR|974
RE|Réunion|EUR|262
RO|Romania|RON|40
RS|Serbia|RSD|381
RU|Russia|RUB|7
RW|Rwanda|RWF|250
SA|Saudi Arabia|SAR|966
SB|Solomon Islands|SBD|677
SC|Seychelles|SCR|248
SD|Sudan|SDG|249
SE|Sweden|SEK|46
SG|Singapore|SGD|65
SH|Saint Helena|SHP|290
SI|Slovenia|EUR|386
SJ|Svalbard and Jan Mayen|NOK|47
SK|Slovakia|EUR|421
SL|Sierra Leone|SLE|232
SM|San Marino|EUR|378
SN|Senegal|XOF|221
SO|Somalia|SOS|252
SR|Suriname|SRD|597
SS|South Sudan|SSP|211
ST|São Tomé and Príncipe|STN|239
SV|El Salvador|USD|503
SX|Sint Maarten|ANG|1
SY|Syria|SYP|963
SZ|Eswatini|SZL|268
TC|Turks and Caicos Islands|USD|1
TD|Chad|XAF|235
TF|French Southern Territories|EUR|262
TG|Togo|XOF|228
TH|Thailand|THB|66
TJ|Tajikistan|TJS|992
TK|Tokelau|NZD|690
TL|Timor-Leste|USD|670
TM|Turkmenistan|TMT|993
TN|Tunisia|TND|216
TO|Tonga|TOP|676
TR|Türkiye|TRY|90
TT|Trinidad and Tobago|TTD|1
TV|Tuvalu|AUD|688
TW|Taiwan|TWD|886
TZ|Tanzania|TZS|255
UA|Ukraine|UAH|380
UG|Uganda|UGX|256
UM|U.S. Outlying Islands|USD|1
US|United States|USD|1
UY|Uruguay|UYU|598
UZ|Uzbekistan|UZS|998
VA|Vatican City|EUR|39
VC|Saint Vincent and the Grenadines|XCD|1
VE|Venezuela|VES|58
VG|British Virgin Islands|USD|1
VI|U.S. Virgin Islands|USD|1
VN|Vietnam|VND|84
VU|Vanuatu|VUV|678
WF|Wallis and Futuna|XPF|681
WS|Samoa|WST|685
XK|Kosovo|EUR|383
YE|Yemen|YER|967
YT|Mayotte|EUR|262
ZA|South Africa|ZAR|27
ZM|Zambia|ZMW|260
ZW|Zimbabwe|USD|263
`;

// A well-known city, used in placeholders ("e.g. PetCare Clinic, Lahore").
const CITIES = {
  PK: 'Lahore', IN: 'Mumbai', AE: 'Dubai', SA: 'Riyadh', QA: 'Doha', KW: 'Kuwait City', BH: 'Manama',
  OM: 'Muscat', BD: 'Dhaka', LK: 'Colombo', NP: 'Kathmandu', AF: 'Kabul', GB: 'London', IE: 'Dublin',
  US: 'New York', CA: 'Toronto', AU: 'Sydney', NZ: 'Auckland', DE: 'Berlin', FR: 'Paris', ES: 'Madrid',
  IT: 'Rome', NL: 'Amsterdam', TR: 'Istanbul', EG: 'Cairo', NG: 'Lagos', KE: 'Nairobi', ZA: 'Cape Town',
  MY: 'Kuala Lumpur', SG: 'Singapore', JP: 'Tokyo', CN: 'Shanghai', HK: 'Hong Kong', PH: 'Manila',
  ID: 'Jakarta', TH: 'Bangkok', BR: 'São Paulo', MX: 'Mexico City',
};

// Other names people search for.
const ALIASES = {
  GB: 'UK Britain England Scotland Wales', US: 'USA America', AE: 'UAE Emirates Dubai Abu Dhabi',
  TR: 'Turkey', CI: 'Ivory Coast', CZ: 'Czech Republic', MM: 'Burma', SZ: 'Swaziland',
  MK: 'Macedonia', CV: 'Cabo Verde', KR: 'Korea', KP: 'Korea', NL: 'Holland', CD: 'DR Congo Zaire',
  SA: 'KSA', VA: 'Holy See', TL: 'East Timor',
};

/** code -> { code, name, currency, dial, city? } for every ISO 3166-1 country. */
export const COUNTRIES = {};
COUNTRY_TABLE.trim()
  .split('\n')
  .forEach((line) => {
    const [code, name, currency, dial] = line.trim().split('|');
    COUNTRIES[code] = { code, name, currency, dial, ...(CITIES[code] ? { city: CITIES[code] } : {}) };
  });

/** Every country, sorted by name. */
export const COUNTRY_LIST = Object.values(COUNTRIES).sort((a, b) => a.name.localeCompare(b.name));

export const isCountryCode = (code) => typeof code === 'string' && Object.prototype.hasOwnProperty.call(COUNTRIES, code);

export const countryName = (code) => COUNTRIES[code]?.name || code || '';

/** 'GB' -> the flag emoji (two regional indicator symbols). '' for anything else. */
export const flagEmoji = (code) => {
  if (typeof code !== 'string' || !/^[A-Z]{2}$/.test(code)) return '';
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
};

/** Search text for a country (name, code and other names), lower case. */
export const countrySearchText = (code) =>
  `${countryName(code)} ${code} ${ALIASES[code] || ''}`.toLowerCase();

/**
 * Display currencies: every currency the app can convert to (the bundled
 * exchange-rate table in utils/money.js has a rate for each). `symbol` is only
 * a fallback for when Intl can't format the currency.
 */
export const CURRENCIES = {
  PKR: { name: 'Pakistani rupee', symbol: 'Rs', decimals: 2 },
  USD: { name: 'US dollar', symbol: '$', decimals: 2 },
  EUR: { name: 'Euro', symbol: '€', decimals: 2 },
  GBP: { name: 'British pound', symbol: '£', decimals: 2 },
  AED: { name: 'UAE dirham', symbol: 'AED', decimals: 2 },
  SAR: { name: 'Saudi riyal', symbol: 'SAR', decimals: 2 },
  QAR: { name: 'Qatari riyal', symbol: 'QAR', decimals: 2 },
  KWD: { name: 'Kuwaiti dinar', symbol: 'KWD', decimals: 3 },
  OMR: { name: 'Omani rial', symbol: 'OMR', decimals: 3 },
  BHD: { name: 'Bahraini dinar', symbol: 'BHD', decimals: 3 },
  INR: { name: 'Indian rupee', symbol: '₹', decimals: 2 },
  BDT: { name: 'Bangladeshi taka', symbol: 'Tk', decimals: 2 },
  LKR: { name: 'Sri Lankan rupee', symbol: 'LKR', decimals: 2 },
  NPR: { name: 'Nepalese rupee', symbol: 'NPR', decimals: 2 },
  AFN: { name: 'Afghan afghani', symbol: 'AFN', decimals: 2 },
  CNY: { name: 'Chinese yuan', symbol: 'CN¥', decimals: 2 },
  JPY: { name: 'Japanese yen', symbol: '¥', decimals: 0 },
  KRW: { name: 'South Korean won', symbol: '₩', decimals: 0 },
  HKD: { name: 'Hong Kong dollar', symbol: 'HK$', decimals: 2 },
  SGD: { name: 'Singapore dollar', symbol: 'S$', decimals: 2 },
  MYR: { name: 'Malaysian ringgit', symbol: 'RM', decimals: 2 },
  THB: { name: 'Thai baht', symbol: '฿', decimals: 2 },
  IDR: { name: 'Indonesian rupiah', symbol: 'Rp', decimals: 0 },
  PHP: { name: 'Philippine peso', symbol: '₱', decimals: 2 },
  TRY: { name: 'Turkish lira', symbol: '₺', decimals: 2 },
  CHF: { name: 'Swiss franc', symbol: 'CHF', decimals: 2 },
  SEK: { name: 'Swedish krona', symbol: 'SEK', decimals: 2 },
  NOK: { name: 'Norwegian krone', symbol: 'NOK', decimals: 2 },
  DKK: { name: 'Danish krone', symbol: 'DKK', decimals: 2 },
  AUD: { name: 'Australian dollar', symbol: 'A$', decimals: 2 },
  NZD: { name: 'New Zealand dollar', symbol: 'NZ$', decimals: 2 },
  CAD: { name: 'Canadian dollar', symbol: 'CA$', decimals: 2 },
  ZAR: { name: 'South African rand', symbol: 'R', decimals: 2 },
  EGP: { name: 'Egyptian pound', symbol: 'E£', decimals: 2 },
  NGN: { name: 'Nigerian naira', symbol: '₦', decimals: 2 },
  KES: { name: 'Kenyan shilling', symbol: 'KSh', decimals: 2 },
  BRL: { name: 'Brazilian real', symbol: 'R$', decimals: 2 },
  MXN: { name: 'Mexican peso', symbol: 'MX$', decimals: 2 },
};

/** Currencies in picker order: PKR first, then by code. */
export const CURRENCY_LIST = Object.keys(CURRENCIES)
  .sort((a, b) => (a === 'PKR' ? -1 : b === 'PKR' ? 1 : a.localeCompare(b)))
  .map((code) => ({ code, ...CURRENCIES[code] }));

export const isCurrencyCode = (code) => typeof code === 'string' && Object.prototype.hasOwnProperty.call(CURRENCIES, code);

export const currencyName = (code) => CURRENCIES[code]?.name || code || '';

// Rule sets.
/** Countries that measure road distances in miles. */
export const IMPERIAL_COUNTRIES = ['US', 'GB', 'LR', 'MM'];
/** Countries that write dates month first (03/04/2026 is 4 March). */
export const MONTH_FIRST_COUNTRIES = ['US', 'PH'];

export const unitsFor = (country) => (IMPERIAL_COUNTRIES.includes(country) ? 'mi' : 'km');
export const dateOrderFor = (country) => (MONTH_FIRST_COUNTRIES.includes(country) ? 'mdy' : 'dmy');

/** The country's own currency when the app can convert to it, else US dollars. */
export const defaultCurrencyFor = (country) => {
  const cur = COUNTRIES[country]?.currency;
  return cur && isCurrencyCode(cur) ? cur : 'USD';
};

/**
 * Time zones offered for a vet's weekly hours (and used for labels like
 * "London time"). { id: IANA name, label, country }.
 */
export const TIME_ZONES = [
  { id: 'Asia/Karachi', label: 'Pakistan', country: 'PK' },
  { id: 'Asia/Kolkata', label: 'India', country: 'IN' },
  { id: 'Asia/Dubai', label: 'Dubai', country: 'AE' },
  { id: 'Asia/Riyadh', label: 'Riyadh', country: 'SA' },
  { id: 'Asia/Qatar', label: 'Doha', country: 'QA' },
  { id: 'Asia/Kuwait', label: 'Kuwait', country: 'KW' },
  { id: 'Asia/Bahrain', label: 'Bahrain', country: 'BH' },
  { id: 'Asia/Muscat', label: 'Muscat', country: 'OM' },
  { id: 'Asia/Kabul', label: 'Kabul', country: 'AF' },
  { id: 'Asia/Tehran', label: 'Tehran', country: 'IR' },
  { id: 'Asia/Dhaka', label: 'Dhaka', country: 'BD' },
  { id: 'Asia/Kathmandu', label: 'Kathmandu', country: 'NP' },
  { id: 'Asia/Colombo', label: 'Colombo', country: 'LK' },
  { id: 'Asia/Bangkok', label: 'Bangkok', country: 'TH' },
  { id: 'Asia/Jakarta', label: 'Jakarta', country: 'ID' },
  { id: 'Asia/Kuala_Lumpur', label: 'Kuala Lumpur', country: 'MY' },
  { id: 'Asia/Singapore', label: 'Singapore', country: 'SG' },
  { id: 'Asia/Manila', label: 'Manila', country: 'PH' },
  { id: 'Asia/Hong_Kong', label: 'Hong Kong', country: 'HK' },
  { id: 'Asia/Shanghai', label: 'China', country: 'CN' },
  { id: 'Asia/Seoul', label: 'Seoul', country: 'KR' },
  { id: 'Asia/Tokyo', label: 'Tokyo', country: 'JP' },
  { id: 'Australia/Perth', label: 'Perth', country: 'AU' },
  { id: 'Australia/Darwin', label: 'Darwin', country: 'AU' },
  { id: 'Australia/Adelaide', label: 'Adelaide', country: 'AU' },
  { id: 'Australia/Brisbane', label: 'Brisbane', country: 'AU' },
  { id: 'Australia/Sydney', label: 'Sydney', country: 'AU' },
  { id: 'Australia/Melbourne', label: 'Melbourne', country: 'AU' },
  { id: 'Australia/Hobart', label: 'Hobart', country: 'AU' },
  { id: 'Pacific/Auckland', label: 'Auckland', country: 'NZ' },
  { id: 'Europe/London', label: 'London', country: 'GB' },
  { id: 'Europe/Dublin', label: 'Dublin', country: 'IE' },
  { id: 'Europe/Lisbon', label: 'Lisbon', country: 'PT' },
  { id: 'Europe/Madrid', label: 'Madrid', country: 'ES' },
  { id: 'Europe/Paris', label: 'Paris', country: 'FR' },
  { id: 'Europe/Brussels', label: 'Brussels', country: 'BE' },
  { id: 'Europe/Amsterdam', label: 'Amsterdam', country: 'NL' },
  { id: 'Europe/Berlin', label: 'Berlin', country: 'DE' },
  { id: 'Europe/Zurich', label: 'Zurich', country: 'CH' },
  { id: 'Europe/Rome', label: 'Rome', country: 'IT' },
  { id: 'Europe/Vienna', label: 'Vienna', country: 'AT' },
  { id: 'Europe/Copenhagen', label: 'Copenhagen', country: 'DK' },
  { id: 'Europe/Oslo', label: 'Oslo', country: 'NO' },
  { id: 'Europe/Stockholm', label: 'Stockholm', country: 'SE' },
  { id: 'Europe/Warsaw', label: 'Warsaw', country: 'PL' },
  { id: 'Europe/Helsinki', label: 'Helsinki', country: 'FI' },
  { id: 'Europe/Athens', label: 'Athens', country: 'GR' },
  { id: 'Europe/Istanbul', label: 'Istanbul', country: 'TR' },
  { id: 'Africa/Cairo', label: 'Cairo', country: 'EG' },
  { id: 'Africa/Lagos', label: 'Lagos', country: 'NG' },
  { id: 'Africa/Nairobi', label: 'Nairobi', country: 'KE' },
  { id: 'Africa/Johannesburg', label: 'Johannesburg', country: 'ZA' },
  { id: 'America/Sao_Paulo', label: 'São Paulo', country: 'BR' },
  { id: 'America/Argentina/Buenos_Aires', label: 'Buenos Aires', country: 'AR' },
  { id: 'America/Halifax', label: 'Halifax', country: 'CA' },
  { id: 'America/New_York', label: 'New York', country: 'US' },
  { id: 'America/Toronto', label: 'Toronto', country: 'CA' },
  { id: 'America/Chicago', label: 'Chicago', country: 'US' },
  { id: 'America/Winnipeg', label: 'Winnipeg', country: 'CA' },
  { id: 'America/Mexico_City', label: 'Mexico City', country: 'MX' },
  { id: 'America/Denver', label: 'Denver', country: 'US' },
  { id: 'America/Edmonton', label: 'Edmonton', country: 'CA' },
  { id: 'America/Phoenix', label: 'Phoenix', country: 'US' },
  { id: 'America/Los_Angeles', label: 'Los Angeles', country: 'US' },
  { id: 'America/Vancouver', label: 'Vancouver', country: 'CA' },
  { id: 'America/Anchorage', label: 'Anchorage', country: 'US' },
  { id: 'Pacific/Honolulu', label: 'Honolulu', country: 'US' },
  { id: 'UTC', label: 'UTC', country: null },
];

/** IANA zone -> country, for automatic detection. UTC, GMT and Etc/* map to nothing. */
export const TZ_COUNTRY = {
  'Asia/Calcutta': 'IN',
  'Europe/Kiev': 'UA',
  'Europe/Kyiv': 'UA',
  'Europe/Moscow': 'RU',
  'Europe/Prague': 'CZ',
  'Europe/Budapest': 'HU',
  'Europe/Bucharest': 'RO',
  'Europe/Sofia': 'BG',
  'Europe/Belgrade': 'RS',
  'Europe/Zagreb': 'HR',
  'Europe/Luxembourg': 'LU',
  'Europe/Riga': 'LV',
  'Europe/Vilnius': 'LT',
  'Europe/Tallinn': 'EE',
  'Atlantic/Reykjavik': 'IS',
  'Asia/Baghdad': 'IQ',
  'Asia/Amman': 'JO',
  'Asia/Beirut': 'LB',
  'Asia/Jerusalem': 'IL',
  'Asia/Tel_Aviv': 'IL',
  'Asia/Tashkent': 'UZ',
  'Asia/Almaty': 'KZ',
  'Asia/Yangon': 'MM',
  'Asia/Rangoon': 'MM',
  'Asia/Ho_Chi_Minh': 'VN',
  'Asia/Saigon': 'VN',
  'Asia/Taipei': 'TW',
  'Asia/Macau': 'MO',
  'Asia/Thimphu': 'BT',
  'Indian/Maldives': 'MV',
  'Indian/Mauritius': 'MU',
  'Africa/Casablanca': 'MA',
  'Africa/Algiers': 'DZ',
  'Africa/Tunis': 'TN',
  'Africa/Accra': 'GH',
  'Africa/Addis_Ababa': 'ET',
  'Africa/Dar_es_Salaam': 'TZ',
  'Africa/Kampala': 'UG',
  'Africa/Khartoum': 'SD',
  'America/Bogota': 'CO',
  'America/Lima': 'PE',
  'America/Santiago': 'CL',
  'America/Caracas': 'VE',
  'America/Montevideo': 'UY',
  'America/Regina': 'CA',
  'America/St_Johns': 'CA',
  'America/Detroit': 'US',
  'America/Indiana/Indianapolis': 'US',
  'America/Boise': 'US',
  'America/Puerto_Rico': 'PR',
  'America/Jamaica': 'JM',
  'America/Panama': 'PA',
  'America/Guatemala': 'GT',
  'America/Costa_Rica': 'CR',
  'Pacific/Fiji': 'FJ',
  'Pacific/Port_Moresby': 'PG',
  'Europe/Belfast': 'GB',
};
TIME_ZONES.forEach((z) => {
  if (z.country) TZ_COUNTRY[z.id] = z.country;
});
