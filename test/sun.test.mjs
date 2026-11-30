import test from 'node:test';
import assert from 'node:assert/strict';
import * as sun from '../src/sun.js';

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);
const hm = (h, m) => h * 60 + m;
const boston = { lat: 42.3601, lon: -71.0589 };

test('dates round-trip through midnight UTC', () => {
  assert.equal(sun.isoDay(sun.dayMs('2026-06-21')), '2026-06-21');
  assert.equal(sun.dayMs('1970-01-02'), 86400000);
});

test('declination at the solstices and equinox', () => {
  near(sun.sunAt(Date.UTC(2026, 5, 21, 12)).decl, 23.44, 0.05);
  near(sun.sunAt(Date.UTC(2026, 11, 21, 12)).decl, -23.44, 0.05);
  near(sun.sunAt(Date.UTC(2026, 2, 20, 15)).decl, 0, 0.1);
});

test('equation of time: sundials run ahead in early November, behind in mid February', () => {
  near(sun.sunAt(Date.UTC(2026, 10, 3, 12)).eq, 16.4, 0.3);
  near(sun.sunAt(Date.UTC(2026, 1, 11, 12)).eq, -14.2, 0.3);
});

test('time zone offsets follow DST', () => {
  assert.equal(sun.zoneOffset('America/New_York', Date.UTC(2026, 5, 21, 12)), -240);
  assert.equal(sun.zoneOffset('America/New_York', Date.UTC(2026, 11, 21, 12)), -300);
  assert.equal(sun.zoneOffset('Asia/Kolkata', Date.UTC(2026, 0, 1)), 330);
  assert.equal(sun.zoneOffset('Etc/GMT+5', Date.UTC(2026, 0, 1)), -300);
});

test('Boston at the June solstice: up at 5:07, down at 8:25, 15 h 17 m of day', () => {
  const m = sun.measures(boston.lat, boston.lon, sun.dayMs('2026-06-21'), -240);
  assert.equal(m.state, null);
  near(m.sunrise, hm(5, 7), 2);
  near(m.sunset, hm(20, 25), 2);
  near(m.dayLength, hm(15, 17), 3);
  near(m.nightLength, 1440 - m.dayLength, 1e-9);
  near(m.noonAltitude, 90 - 42.36 + 23.44, 0.1);
  near(m.noon, hm(12, 46), 2);
  near(m.behind, 46, 2);
  near(m.twilight.civil.minutes, 34, 3);
  assert.ok(m.twilight.nautical.minutes > m.twilight.civil.minutes);
  assert.ok(m.twilight.astronomical.minutes > m.twilight.nautical.minutes);
  near(m.dayChange, 0, 0.2);
});

test('Boston at the December solstice: 7:10 to 4:13 on standard time', () => {
  const m = sun.measures(boston.lat, boston.lon, sun.dayMs('2026-12-21'), -300);
  near(m.sunrise, hm(7, 10), 2);
  near(m.sunset, hm(16, 13), 2);
  near(m.noon, hm(11, 42), 2);
  near(m.behind, -18, 2);
});

test('day length grows fastest at the March equinox', () => {
  const m = sun.measures(boston.lat, boston.lon, sun.dayMs('2026-03-20'), -240);
  near(m.dayChange, 2.7, 0.3);
  const s = sun.measures(boston.lat, boston.lon, sun.dayMs('2026-09-22'), -240);
  near(s.dayChange, -2.7, 0.3);
});

test('the equator has about twelve hours all year', () => {
  for (const d of ['2026-01-15', '2026-07-15']) {
    near(sun.measures(0, 0, sun.dayMs(d), 0).dayLength, hm(12, 7), 3);
  }
});

test('polar day and night, and twilight all night', () => {
  const tromsoJune = sun.measures(69.65, 18.96, sun.dayMs('2026-06-21'), 120);
  assert.equal(tromsoJune.state, 'day');
  assert.equal(tromsoJune.sunrise, null);
  assert.equal(tromsoJune.dayLength, 1440);
  assert.equal(tromsoJune.twilight.civil.state, 'day');
  const tromsoDec = sun.measures(69.65, 18.96, sun.dayMs('2026-12-21'), 60);
  assert.equal(tromsoDec.state, 'night');
  assert.equal(tromsoDec.dayLength, 0);
  assert.ok(tromsoDec.noonAltitude < 0);
  // London in June never gets astronomically dark.
  const london = sun.measures(51.5, -0.12, sun.dayMs('2026-06-21'), 60);
  assert.equal(london.state, null);
  assert.equal(london.twilight.astronomical.state, 'white');
  assert.ok(london.twilight.civil.minutes > 30);
});

test('golden hour runs longer toward the poles', () => {
  const quito = sun.measures(-0.18, -78.47, sun.dayMs('2026-03-20'), -300).golden.minutes;
  const oslo = sun.measures(59.91, 10.75, sun.dayMs('2026-03-20'), 60).golden.minutes;
  near(quito, 40, 3);
  assert.ok(oslo > quito * 1.7);
});

test('near the date line, noon comes just after midnight UTC', () => {
  const { noon } = sun.solarDay(-17.7, 178.0, sun.dayMs('2026-06-21'));
  assert.ok(noon > 0 && noon < 15);
  near(sun.measures(-17.7, 178.0, sun.dayMs('2026-06-21'), 720).noon, hm(12, 10), 2);
});

test('altitude: overhead at noon on the subsolar point, below the horizon at midnight', () => {
  const at = Date.UTC(2026, 5, 21, 12);
  const { decl, eq } = sun.sunAt(at);
  near(sun.altitude(decl, -eq / 4, at), 90, 0.05);
  near(sun.altitude(boston.lat, boston.lon, Date.UTC(2026, 5, 21, 4, 46)), -(90 - 42.36 - 23.44), 0.3);
});

test('sun pins as KML: a point each, every measure as description and data, text escaped', async () => {
  const { sunKml } = await import('../src/core.js');
  const kml = sunKml({
    name: 'Sun on 2026-11-30',
    date: '2026-11-30',
    pins: [{ name: 'Boston & around', lat: boston.lat, lon: boston.lon, rows: [['Sunrise', '6:53 am'], ['Time zone', 'America/New_York']] }],
  });
  assert.match(kml, /<name>Sun on 2026-11-30<\/name>/);
  assert.match(kml, /<name>Boston &amp; around<\/name>/);
  assert.match(kml, /<coordinates>-71\.05890,42\.36010,0<\/coordinates>/);
  assert.match(kml, /<description>2026-11-30\nSunrise: 6:53 am\nTime zone: America\/New_York<\/description>/);
  assert.match(kml, /<Data name="Sunrise"><value>6:53 am<\/value><\/Data>/);
  assert.equal(kml.match(/<Placemark>/g).length, 1);
  assert.equal(sunKml({ name: 'x', date: 'd', pins: [] }).includes('<Placemark>'), false);
});

test('viewRange fits the values on show and skips cells with none', () => {
  assert.deepEqual(sun.viewRange([300, NaN, 420, 360], { lo: 240, hi: 600 }), { lo: 300, hi: 420 });
  assert.deepEqual(sun.viewRange(new Float32Array([NaN, NaN]), { lo: 0, hi: 1440 }), { lo: 0, hi: 1440 });
});

test('viewRange keeps a diverging ramp centered', () => {
  assert.deepEqual(sun.viewRange([1, 2, 4], { lo: -6, hi: 6, diverging: true }), { lo: -4, hi: 4 });
  assert.deepEqual(sun.viewRange([700, 730], { lo: 600, hi: 840, diverging: true }), { lo: 700, hi: 740 });
});

test('viewRange widens one value everywhere into a thin band', () => {
  const r = sun.viewRange([500, 500], { lo: 0, hi: 1440 });
  assert.ok(r.lo < 500 && r.hi > 500 && r.hi - r.lo > 0);
  const d = sun.viewRange([0, 0], { lo: -6, hi: 6, diverging: true });
  assert.ok(d.lo < 0 && d.hi > 0);
});

test('lights by altitude', () => {
  assert.equal(sun.lightAt(30), 'day');
  assert.equal(sun.lightAt(2), 'low');
  assert.equal(sun.lightAt(-3), 'civil');
  assert.equal(sun.lightAt(-10), 'nautical');
  assert.equal(sun.lightAt(-15), 'astronomical');
  assert.equal(sun.lightAt(-40), 'night');
});

test('day bands cover the clock day and put daylight around solar noon', () => {
  const day = sun.dayMs('2026-06-21');
  const bands = sun.dayBands(boston.lat, boston.lon, day, -240);
  assert.equal(bands[0].from, 0);
  assert.equal(bands[bands.length - 1].to, 1440);
  for (let i = 1; i < bands.length; i++) {
    assert.equal(bands[i].from, bands[i - 1].to);
    assert.notEqual(bands[i].light, bands[i - 1].light);
  }
  assert.equal(bands[0].light, 'night');
  const noon = sun.measures(boston.lat, boston.lon, day, -240).noon;
  assert.equal(bands.find((b) => b.from <= noon && noon < b.to).light, 'day');
  // the sun is up (day or low) for the day length, to within a few steps
  const up = bands.filter((b) => b.light === 'day' || b.light === 'low').reduce((s, b) => s + b.to - b.from, 0);
  near(up, sun.measures(boston.lat, boston.lon, day, -240).dayLength, 10);
});

test('day bands in the polar day are one light, never night', () => {
  const bands = sun.dayBands(78.2, 15.6, sun.dayMs('2026-06-21'), 120);
  assert.ok(bands.every((b) => b.light === 'day'));
});
