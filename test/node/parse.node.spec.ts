// This file runs under the "node" vitest project (see vite.config.js),
// a real Node environment with no `window` or `document` globals. That
// lets it actually exercise parseGPX's non-browser guard clause, instead
// of only simulating the absence of a browser DOM.
import { afterEach, expect, test, vi } from 'vitest'
import { DOMParser } from 'xmldom-qsa'

import { parseGPX, parseGPXWithCustomParser } from '../../lib/index'
import { testGPXFile } from '../test-gpx-file'

afterEach(() => {
	vi.unstubAllGlobals()
})

test('parseGPX fails gracefully outside a browser environment', () => {
	expect(typeof document).toBe('undefined')

	const [parsedGPX, error] = parseGPX(testGPXFile)

	expect(parsedGPX).toBeNull()
	expect(error).toBeInstanceOf(Error)
	expect(error?.message).toBe('Provided parsing method failed.')
})

test('parseGPX logs and fails when document exists but window does not', () => {
	// A real browser always has both, and plain Node has neither; this
	// covers the in-between case some non-browser DOM shims can produce.
	vi.stubGlobal('document', {})
	expect(typeof window).toBe('undefined')
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

	const [parsedGPX, error] = parseGPX(testGPXFile)

	expect(parsedGPX).toBeNull()
	expect(error).toBeInstanceOf(Error)
	expect(consoleError).toHaveBeenCalledWith(
		'window is undefined, try to use the parseGPXWithCustomParser method'
	)
})

test('includes the last track point in the elapsed time', () => {
	const xml = `<gpx version="1.1" creator="Example" xmlns="http://www.topografix.com/GPX/1/1">
		<trk><trkseg>
			<trkpt lat="45.0" lon="1.0"><time>2026-12-01T10:00:00Z</time></trkpt>
			<trkpt lat="45.002" lon="1.0"><time>2026-12-01T10:02:00Z</time></trkpt>
		</trkseg></trk>
	</gpx>`
	const [gpx, error] = parseGPXWithCustomParser(xml, (source) =>
		new DOMParser().parseFromString(source, 'text/xml')
	)
	if (error) throw error

	expect(gpx.tracks[0].duration).toMatchObject({
		startTime: new Date('2026-12-01T10:00:00Z'),
		endTime: new Date('2026-12-01T10:02:00Z'),
		totalDuration: 120,
	})
})
