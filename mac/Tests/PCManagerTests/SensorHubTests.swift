// Built by Hari - MIT License
// SensorHub mode switching: priming, dropping samples that ran across sleep/wake or a visibility switch.

import XCTest
import PCMSensors
@testable import PCManager

@MainActor
final class SensorHubTests: XCTestCase {
    /// Holds background jobs and delayed callbacks so a test decides when each one finishes.
    @MainActor final class Harness {
        var jobs: [(job: @Sendable () -> LiveSample, done: @MainActor (LiveSample) -> Void)] = []
        var delayed: [@MainActor () -> Void] = []
        var fullCalls = 0, lightCalls = 0

        func makeHub() -> SensorHub {
            SensorHub(
                fullSample: { LiveSampleFixture.make(cpu: 50, ram: 40, temp: 60) },
                lightSample: { _ in LiveSampleFixture.make(cpu: 5, ram: 40, temp: nil) },
                run: { [unowned self] job, done in self.jobs.append((job, done)) },
                after: { [unowned self] _, body in self.delayed.append(body) })
        }

        /// Finish the oldest pending sample.
        @MainActor func finishNext() {
            let j = jobs.removeFirst()
            j.done(j.job())
        }

        @MainActor func fireDelayed() {
            let d = delayed; delayed = []
            d.forEach { $0() }
        }
    }

    func testFirstVisibleSampleIsPrimedAndDropped() {
        let h = Harness(), hub = h.makeHub()
        hub.setPopoverVisible(true)
        XCTAssertEqual(h.jobs.count, 1)
        h.finishNext()                       // priming sample
        XCTAssertNil(hub.latest, "the priming sample spans idle time and must not be shown")
        XCTAssertTrue(hub.history.isEmpty)
        h.fireDelayed()                      // the quick follow-up tick
        h.finishNext()
        XCTAssertEqual(hub.latest?.cpuLoad, 50)
        XCTAssertEqual(hub.history.count, 1)
    }

    func testSampleRunningAcrossSleepIsDiscarded() {
        let h = Harness(), hub = h.makeHub()
        hub.setPopoverVisible(true)
        h.finishNext(); h.fireDelayed()      // primed; a real sample is now in flight
        XCTAssertEqual(h.jobs.count, 1)
        hub.willSleep()
        hub.didWake()                        // its tick is skipped: the old sample is still in flight
        h.finishNext()                       // the old sample completes after wake
        XCTAssertNil(hub.latest, "a sample that ran across sleep must not be published")
        XCTAssertEqual(h.jobs.count, 1, "the hub primes again straight away")
        h.finishNext()                       // new priming sample, dropped
        XCTAssertNil(hub.latest)
        h.fireDelayed(); h.finishNext()
        XCTAssertEqual(hub.latest?.cpuLoad, 50)
    }

    func testVisibilitySwitchDropsInFlightSampleAndPrimesLightMode() {
        let h = Harness(), hub = h.makeHub()
        hub.setPopoverVisible(true)
        h.finishNext(); h.fireDelayed()      // a full sample is in flight
        hub.setPopoverVisible(false)         // switch to hidden while it runs
        h.finishNext()                       // stale full sample: dropped, light priming queued
        XCTAssertNil(hub.latest)
        XCTAssertNil(hub.menuSample)
        h.finishNext()                       // light priming, dropped
        XCTAssertNil(hub.menuSample)
        h.fireDelayed(); h.finishNext()      // first real light sample
        XCTAssertEqual(hub.menuSample?.cpuLoad, 5)
        XCTAssertNil(hub.latest, "light samples only feed the menu bar")
    }

    func testRapidReversalStillPublishesOnlyFreshVisibleSample() {
        let h = Harness(), hub = h.makeHub()
        hub.setPopoverVisible(true)
        hub.setPopoverVisible(false)
        hub.setPopoverVisible(true)          // ends visible; one priming job was started at the first switch
        while !h.jobs.isEmpty || !h.delayed.isEmpty {
            if !h.jobs.isEmpty { h.finishNext() } else { h.fireDelayed() }
            if hub.latest != nil { break }
        }
        XCTAssertEqual(hub.latest?.cpuLoad, 50)
        XCTAssertEqual(hub.history.count, 1)
    }
}
