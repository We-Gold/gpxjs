import { DEFAULT_OPTIONS } from './options'
import type { Distance, Duration, Elevation, Options, Point } from './types'

// calculateDistance/Duration/Elevation/Slopes each take different extra
// arguments and return different types, so this shared type has to be able
// to describe all of them at once. Narrowing args/the return type to
// `unknown` would make those concrete functions fail to typecheck against
// this alias, since `unknown` can't stand in for a specific parameter type
// like `Distance` or `Options`.
// biome-ignore lint/suspicious/noExplicitAny: see comment above
export type MathHelperFunction = (points: Point[], ...args: any[]) => any

/**
 * The extra (non-`points`) argument tuple of a specific `MathHelperFunction`,
 * e.g. `[Distance, Options?]` for `calculateDuration`. Used to type
 * `ParsedGPX.applyToTrack`/`applyToRoute` generically, so calling them with a
 * specific helper (e.g. `calculateDistance`) infers concrete argument and
 * return types instead of `any`.
 */
export type MathHelperArgs<F extends MathHelperFunction> = F extends (
	points: Point[],
	...args: infer A
) => unknown
	? A
	: never

/** Mean radius of the Earth, in meters, used by the haversine formula. */
const EARTH_RADIUS_METERS = 6371000

/**
 * Size of the trailing window, in milliseconds, used to compute a point's
 * average speed in `calculateDuration`.
 */
const AVERAGE_SPEED_WINDOW_MS = 10000

/**
 * Calculates the distances along a series of points using the haversine formula internally.
 *
 * @param points An array containing points with latitudes and longitudes
 * @returns A distance object containing the total distance and the cumulative distances
 */
export const calculateDistance = ((points: Point[]): Distance => {
	const cumulativeDistance = [0]

	// Incrementally calculate the distance between adjacent points until
	// all of the distances have been accumulated
	for (let i = 0; i < points.length - 1; i++) {
		const currentTotalDistance =
			cumulativeDistance[i] + haversineDistance(points[i], points[i + 1])
		cumulativeDistance.push(currentTotalDistance)
	}

	return {
		cumulative: cumulativeDistance,
		total: cumulativeDistance[cumulativeDistance.length - 1],
	}
}) satisfies MathHelperFunction

/**
 * Calculate the distance between two points with latitude and longitude
 * using the haversine formula.
 *
 * @param point1 A point with latitude and longitude
 * @param point2 A point with latitude and longitude
 * @returns The distance between the two points
 */
export const haversineDistance = (point1: Point, point2: Point): number => {
	const toRadians = (degrees: number) => (degrees * Math.PI) / 180

	const lat1Radians = toRadians(point1.latitude)
	const lat2Radians = toRadians(point2.latitude)
	const sinDeltaLatitude = Math.sin(
		toRadians(point2.latitude - point1.latitude) / 2
	)
	const sinDeltaLongitude = Math.sin(
		toRadians(point2.longitude - point1.longitude) / 2
	)
	const a =
		sinDeltaLatitude ** 2 +
		Math.cos(lat1Radians) * Math.cos(lat2Radians) * sinDeltaLongitude ** 2
	const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
	return EARTH_RADIUS_METERS * c
}

/**
 * Tracks the timed segments in the trailing speed window. Store prefix
 * sums at possible cutoffs so the window never needs to rescan its points.
 */
function createSpeedWindow() {
	const cutoffs: {
		timestamp: number
		count: number
		totalDistance: number
		totalElapsed: number
	}[] = []
	let windowStart = 0
	let ordered = true
	let origin: number | undefined
	let count = 0
	let totalDistance = 0
	let totalElapsed = 0
	let lastInvalid = 0

	return (timestamp: number, segmentDistance: number) => {
		count++
		if (Number.isNaN(timestamp)) {
			// An invalid date suppresses movement until it leaves the window.
			lastInvalid = count
			return 0
		}

		// Sum offsets rather than large epoch timestamps.
		origin ??= timestamp
		const elapsed = timestamp - origin
		totalElapsed += elapsed
		totalDistance += segmentDistance

		// The backward scan stopped at the last point older than the
		// window. A newer sample with an equal or earlier timestamp
		// supersedes that cutoff, even for out-of-order tracks.
		while (
			cutoffs.length &&
			cutoffs[cutoffs.length - 1].timestamp >= timestamp
		) {
			if (cutoffs[cutoffs.length - 1].timestamp > timestamp)
				ordered = false
			cutoffs.pop()
		}
		cutoffs.push({ timestamp, count, totalDistance, totalElapsed })

		const earliest = timestamp - AVERAGE_SPEED_WINDOW_MS
		if (ordered) {
			while (cutoffs[windowStart].timestamp < earliest) windowStart++
		} else {
			// A clock jumping back and forth could repeatedly traverse
			// the same cutoffs. Binary search instead. Only one cutoff
			// per millisecond can remain in the inclusive window.
			let end = cutoffs.length - 1
			windowStart = Math.max(0, end - AVERAGE_SPEED_WINDOW_MS)
			while (windowStart < end) {
				const mid = Math.floor((windowStart + end) / 2)
				if (cutoffs[mid].timestamp < earliest) windowStart = mid + 1
				else end = mid
			}
		}

		const before = cutoffs[windowStart - 1]
		const skipped = before?.count ?? 0
		if (lastInvalid > skipped) return 0

		// Sum of ages in the window, including repeated timestamps.
		const sumTime =
			(count - skipped) * elapsed -
			(totalElapsed - (before?.totalElapsed ?? 0))
		const sumDistances = totalDistance - (before?.totalDistance ?? 0)
		return sumTime > 0 ? sumDistances / sumTime : 0
	}
}

/**
 * Calculates duration statistics based on distance traveled and the time taken.
 *
 *
 * @param points A list of points with a time
 * @param distance A distance object containing the total distance and the cumulative distances
 * @returns A duration object
 */

export const calculateDuration = ((
	points: Point[],
	distance: Distance,
	calculOptions: Options = DEFAULT_OPTIONS
): Duration => {
	const { avgSpeedThreshold } = calculOptions
	const allTimedPoints: { time: Date; distance: number }[] = []
	const cumulative: number[] = [0]
	const speedWindow = createSpeedWindow()
	let lastTime = 0

	for (let i = 0; i < points.length - 1; i++) {
		const currentPoint = points[i]
		const time = currentPoint.time
		const dist = distance.cumulative[i]
		const previousPoint = cumulative[i]

		if (time !== null) {
			const timestamp = time.getTime()
			const movingTime = timestamp - lastTime
			const avgSpeed = speedWindow(
				timestamp,
				distance.cumulative[i + 1] - dist
			)

			if (movingTime > 0) {
				// Determine if average speed indicates resting
				const nextCumul =
					avgSpeed > avgSpeedThreshold
						? previousPoint + movingTime // Significant movement
						: previousPoint // Resting, no time added

				cumulative.push(nextCumul)
			} else {
				// Handle edge case of no movement
				cumulative.push(previousPoint)
			}

			lastTime = timestamp
			allTimedPoints.push({ time, distance: dist })
		} else {
			// Missing time, do not contribute to cumulative
			cumulative.push(previousPoint)
		}
	}

	const totalDuration =
		allTimedPoints.length === 0
			? 0
			: allTimedPoints[allTimedPoints.length - 1].time.getTime() -
				allTimedPoints[0].time.getTime()

	return {
		startTime: allTimedPoints.length ? allTimedPoints[0].time : null,
		endTime: allTimedPoints.length
			? allTimedPoints[allTimedPoints.length - 1].time
			: null,
		cumulative,
		movingDuration: cumulative[cumulative.length - 1] / 1000, // Convert to seconds
		totalDuration: totalDuration / 1000, // Convert to seconds
	}
}) satisfies MathHelperFunction

/**
 * Calculates details about the elevation of the given points.
 * Points without elevations will be skipped.
 *
 * @param points A list of points with an elevation
 * @returns An elevation object containing details about the elevation of the points
 */
export const calculateElevation = ((points: Point[]): Elevation => {
	let dp = 0
	let dn = 0
	const elevation = []
	let sum = 0

	// Calculate the positive and negative changes over the whole set of points
	for (let i = 0; i < points.length - 1; i++) {
		const nextElevation = points[i + 1]?.elevation
		const currentElevation = points[i]?.elevation

		if (nextElevation !== null && currentElevation !== null) {
			const diff = nextElevation - currentElevation
			if (diff < 0) dn += diff
			else if (diff > 0) dp += diff
		}
	}

	// Store all elevations and calculate the sum of the elevations
	for (const point of points) {
		if (point.elevation !== null) {
			elevation.push(point.elevation)
			sum += point.elevation
		}
	}

	// Find the maximum and minimum elevation
	let max = elevation[0] ?? null
	let min = elevation[0] ?? null
	for (let i = 1; i < elevation.length; i++) {
		if (elevation[i] > max) max = elevation[i]
		if (elevation[i] < min) min = elevation[i]
	}

	return {
		maximum: max,
		minimum: min,
		positive: Math.abs(dp) || null,
		negative: Math.abs(dn) || null,
		average: elevation.length ? sum / elevation.length : null,
	}
}) satisfies MathHelperFunction

/**
 * Calculates the elevation grade as a percent between the adjacent points in the list.
 * Points without elevation will be skipped.
 *
 * @param points A list of points with elevations
 * @param cumulativeDistance A list of cumulative distances aquired through the `calculateDistance` method
 * @returns A list of slopes between the given points
 */
export const calculateSlopes = ((
	points: Point[],
	cumulativeDistance: number[]
): number[] => {
	const slopes = []

	for (let i = 0; i < points.length - 1; i++) {
		const nextElevation = points[i + 1]?.elevation
		const currentElevation = points[i]?.elevation

		if (nextElevation !== null && currentElevation !== null) {
			const elevationDifference = nextElevation - currentElevation
			const displacement =
				cumulativeDistance[i + 1] - cumulativeDistance[i]

			// Calculate the elevation grade as a percentage
			const slope = (elevationDifference * 100) / displacement
			slopes.push(slope)
		}
	}

	return slopes
}) satisfies MathHelperFunction
