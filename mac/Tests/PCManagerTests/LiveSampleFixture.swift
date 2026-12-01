// Built by Hari - MIT License
import PCMSensors

enum LiveSampleFixture {
    static func make(cpu: Double?, ram: Double?, temp: Double?) -> LiveSample {
        var s = LiveSample()
        s.cpuLoad = cpu
        s.ramLoadPct = ram
        s.cpuTemp = temp
        return s
    }
}
