// This file runs under the "node" vitest project (see vite.config.js), using
// xmldom-qsa. Which extension values become numbers depends only on their
// text, not on the DOM implementation, so it doesn't need a browser.

import { describe, expect, test } from 'vitest'
import { DOMParser, XMLSerializer } from 'xmldom-qsa'

import { parseGPXWithCustomParser } from '../../lib/index'
import { stringifyGPX } from '../../lib/stringify'

const parse = (source: string) => {
	const [gpx, error] = parseGPXWithCustomParser(source, (txt) =>
		new DOMParser().parseFromString(txt, 'text/xml')
	)
	if (error) throw error
	return gpx
}

// Puts `value` in each place an extension can hold one: an element with only
// text, an attribute, and text alongside an attribute.
const gpxWithValue = (value: string) => `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Test Creator" xmlns="http://www.topografix.com/GPX/1/1">
	<extensions>
		<element>${value}</element>
		<both attr="${value}">${value}</both>
	</extensions>
</gpx>`

describe('extension number conversion (#45)', () => {
	test.each([
		['0', 0],
		['140', 140],
		['-5', -5],
		['2410.5', 2410.5],
		['-0.25', -0.25],
		// Trailing zeros are common in sensor readings.
		['21.0', 21],
		['98.60', 98.6],
		['9007199254740991', Number.MAX_SAFE_INTEGER],
	])('converts %j to a number', (value, expected) => {
		expect(parse(gpxWithValue(value)).extensions).toStrictEqual({
			element: expected,
			both: { '@attr': expected, '#text': expected },
		})
	})

	test.each([
		'0x1A',
		'0b11',
		'007',
		'-007',
		'00.5',
		'1e3',
		'1.5E-3',
		'Infinity',
		'-Infinity',
		'+5',
		'.5',
		'5.',
		'-',
		'1.2.3',
		// Past Number.MAX_SAFE_INTEGER, where digits would be lost.
		'9007199254740993',
		'-12345678901234567890',
	])('keeps %j as a string, also through stringifyGPX', (value) => {
		const expected = {
			element: value,
			both: { '@attr': value, '#text': value },
		}
		const gpx = parse(gpxWithValue(value))
		expect(gpx.extensions).toStrictEqual(expected)

		const [xml, error] = stringifyGPX(gpx, new XMLSerializer())
		if (error) throw error
		expect(parse(xml).extensions).toStrictEqual(expected)
	})

	test('keeps a whitespace-only attribute as a string', () => {
		const gpx = parse(gpxWithValue('  '))
		expect(gpx.extensions).toStrictEqual({
			element: {},
			both: { '@attr': '  ' },
		})
	})
})
