// Built by Hari - MIT License

import Foundation
import PCMSensorsCore

/// Owns a `Collector` and returns typed samples. Not thread-safe: call from one serial queue.
public final class SensorSampler: @unchecked Sendable {
    private var collector: Collector? = nil
    private let intervalSec: Double

    public init(intervalSec: Double = 2) {
        self.intervalSec = intervalSec
    }

    /// The first call primes baselines (about 0.3 s); later calls return deltas since the previous call.
    public func sample() -> LiveSample {
        let c: Collector
        if let existing = collector {
            c = existing
        } else {
            c = Collector(intervalSec: intervalSec)
            Thread.sleep(forTimeInterval: 0.3)
            collector = c
        }
        return LiveSample(dict: c.collect())
    }
}
