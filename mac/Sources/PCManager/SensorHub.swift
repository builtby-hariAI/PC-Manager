// Built by Hari - MIT License
// Polls the sensor library. Fast (2 s) only while the popover or the window is visible; otherwise a slow 5 s tick that
// only feeds the menu bar text. Sampling runs on a background queue; results are published on the main actor.

import Foundation
import AppKit
import PCMSensors

struct HistoryPoint: Identifiable {
    let id: Int
    let date: Date
    let cpu: Double?
    let ram: Double?
    let temp: Double?
    let netDown: Double?
    let netUp: Double?
}

@MainActor
final class SensorHub: ObservableObject {
    static let shared = SensorHub()

    static let fastInterval: TimeInterval = 2
    static let slowInterval: TimeInterval = 5
    static let historyLimit = 150

    @Published private(set) var latest: LiveSample? = nil
    @Published private(set) var history: [HistoryPoint] = []

    private var popoverVisible = false
    private var windowVisible = false
    private var timer: Timer? = nil
    private var inFlight = false
    private var counter = 0
    private var asleep = false
    private let sampler = SensorSampler(intervalSec: SensorHub.fastInterval)
    private let queue = DispatchQueue(label: "app.pcmanager.sensors", qos: .utility)

    var isVisible: Bool { return popoverVisible || windowVisible }
    var currentInterval: TimeInterval { return isVisible ? SensorHub.fastInterval : SensorHub.slowInterval }

    func start() {
        let center = NSWorkspace.shared.notificationCenter
        center.addObserver(self, selector: #selector(willSleep), name: NSWorkspace.willSleepNotification, object: nil)
        center.addObserver(self, selector: #selector(didWake), name: NSWorkspace.didWakeNotification, object: nil)
        reschedule(sampleNow: true)
    }

    func setPopoverVisible(_ visible: Bool) {
        guard popoverVisible != visible else { return }
        popoverVisible = visible
        reschedule(sampleNow: visible)
    }

    func setWindowVisible(_ visible: Bool) {
        guard windowVisible != visible else { return }
        windowVisible = visible
        reschedule(sampleNow: visible)
    }

    @objc private func willSleep() {
        asleep = true
        timer?.invalidate()
        timer = nil
    }

    @objc private func didWake() {
        asleep = false
        reschedule(sampleNow: true)
    }

    private func reschedule(sampleNow: Bool) {
        timer?.invalidate()
        timer = nil
        if asleep { return }
        let interval = currentInterval
        let t = Timer(timeInterval: interval, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
        t.tolerance = interval * 0.2
        RunLoop.main.add(t, forMode: .common)
        timer = t
        if sampleNow { tick() }
    }

    private func tick() {
        guard !inFlight else { return }
        inFlight = true
        let sampler = self.sampler
        queue.async { [weak self] in
            let sample = sampler.sample()
            Task { @MainActor in self?.receive(sample) }
        }
    }

    private func receive(_ s: LiveSample) {
        inFlight = false
        latest = s
        counter += 1
        history.append(HistoryPoint(id: counter, date: s.date, cpu: s.cpuLoad, ram: s.ramLoadPct,
                                    temp: s.cpuTemp ?? s.gpuTemp, netDown: s.netDownBps, netUp: s.netUpBps))
        if history.count > SensorHub.historyLimit {
            history.removeFirst(history.count - SensorHub.historyLimit)
        }
    }
}
