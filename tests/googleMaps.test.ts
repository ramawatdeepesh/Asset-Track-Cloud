import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGoogleMapsSearchUrl,
  getShareablePropertyMapUrl,
  isValidOptionalGoogleMapsUrl,
  normalizeGoogleMapsUrl,
} from '../src/utils/googleMaps';
import { buildEnquiryListingText } from '../src/utils/enquiryBrochurePdf';
import type { Property } from '../src/types/assetTrack';

test('normalizeGoogleMapsUrl accepts valid https links, upgrades http/short Google Maps links, and blocks unsafe schemes', () => {
  assert.equal(
    normalizeGoogleMapsUrl('https://maps.app.goo.gl/abc123XYZ'),
    'https://maps.app.goo.gl/abc123XYZ'
  );
  assert.equal(
    normalizeGoogleMapsUrl('http://maps.google.com/?q=Indiranagar'),
    'https://maps.google.com/?q=Indiranagar'
  );
  assert.equal(
    normalizeGoogleMapsUrl('maps.app.goo.gl/demoPin'),
    'https://maps.app.goo.gl/demoPin'
  );
  assert.equal(normalizeGoogleMapsUrl('javascript:alert(1)'), '');
  assert.equal(normalizeGoogleMapsUrl('data:text/html,<script>'), '');
  assert.equal(normalizeGoogleMapsUrl('not a url'), '');
  assert.equal(normalizeGoogleMapsUrl(''), '');

  assert.equal(isValidOptionalGoogleMapsUrl(''), true);
  assert.equal(isValidOptionalGoogleMapsUrl('https://maps.app.goo.gl/ok'), true);
  assert.equal(isValidOptionalGoogleMapsUrl('javascript:alert(1)'), false);
});

test('buildGoogleMapsSearchUrl creates a clean shareable Google Maps query URL', () => {
  const url = buildGoogleMapsSearchUrl({
    name: 'Emerald Residency',
    address: 'No. 42, 12th Main',
    locality: 'Indiranagar',
    city: 'Bengaluru',
  });
  assert.ok(url.startsWith('https://www.google.com/maps/search/?api=1&query='));
  assert.ok(url.includes('Emerald%20Residency'));
  assert.ok(url.includes('Bengaluru'));
});

test('buildEnquiryListingText includes Google Maps link when set on property and omits when blank', () => {
  const propWithMap: Property = {
    id: 'prop_1',
    name: 'Emerald Residency',
    locality: 'Indiranagar',
    city: 'Bengaluru',
    address: 'No. 42, 12th Main, Bengaluru 560038',
    googleMapsUrl: 'https://maps.app.goo.gl/emerald42',
    imageUrl: '',
    propertyType: 'Residential',
  };

  const textWithMap = buildEnquiryListingText({
    property: propWithMap,
    landlordProfile: { name: 'Rajesh Sharma', upiId: 'rajesh@okicici' },
  });
  assert.ok(textWithMap.includes('Google Maps: https://maps.app.goo.gl/emerald42'));
  assert.equal(getShareablePropertyMapUrl(propWithMap), 'https://maps.app.goo.gl/emerald42');

  const propWithoutMap: Property = { ...propWithMap, googleMapsUrl: undefined };
  const textWithoutMap = buildEnquiryListingText({
    property: propWithoutMap,
    landlordProfile: { name: 'Rajesh Sharma', upiId: 'rajesh@okicici' },
  });
  assert.ok(!textWithoutMap.includes('Google Maps:'));
});
