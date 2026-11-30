// Built by Hari - MIT License
// Dashboard: KPI tiles, live line charts (in-memory only, no history files) and a small sensor table.

import SwiftUI
import PCMSensors

struct DashboardView: View {
    @EnvironmentObject var hub: SensorHub

    private func series(_ pick: (HistoryPoint) -> Double?) -> [SeriesPoint] {
        return hub.history.compactMap { p in
            guard let v = pick(p) else { return nil }
            return SeriesPoint(id: p.id, date: p.date, value: v)
        }
    }

    private static func batteryDetail(_ s: LiveSample?) -> String? {
        if s?.batteryCharging == true { return "Charging" }
        if let h = s?.batteryHealthPct { return "Health " + Fmt.percent(h) }
        return nil
    }

    var body: some View {
        let s = hub.latest
        let chip: String = s?.chip ?? ""
        let cpuPower: String? = (s == nil) ? nil : "CPU power: " + Fmt.watts(s?.cpuPowerW)   // null stays "Unknown", never 0 W
        let gpuTemp: String? = s?.gpuTemp.map { Fmt.degrees($0) }
        let ramDetail: String? = (s?.ramUsedGB != nil) ? "\(Fmt.gigabytes(s?.ramUsedGB)) of \(Fmt.gigabytes(s?.ramTotalGB))" : nil
        let tempDetail: String? = (s?.cpuTemp == nil) ? "Not exposed on this Mac" : nil
        let batteryDetail: String? = DashboardView.batteryDetail(s)
        VStack(alignment: .leading, spacing: Theme.gap) {
            PageHeader(title: "Dashboard", subtitle: chip.isEmpty ? "Live system stats" : chip)

            LazyVGrid(columns: [GridItem(.adaptive(minimum: 180), spacing: Theme.gap)], spacing: Theme.gap) {
                KPITile(icon: "cpu", label: "CPU", value: Fmt.percent(s?.cpuLoad),
                        detail: cpuPower)
                KPITile(icon: "memorychip", label: "Memory", value: Fmt.percent(s?.ramLoadPct),
                        detail: ramDetail)
                KPITile(icon: "thermometer.medium", label: "CPU temperature", value: Fmt.degrees(s?.cpuTemp),
                        detail: tempDetail)
                KPITile(icon: "display", label: "GPU", value: Fmt.percent(s?.gpuLoad), detail: gpuTemp)
                KPITile(icon: "arrow.down.circle", label: "Network down", value: Fmt.rate(s?.netDownBps),
                        detail: "Up " + Fmt.rate(s?.netUpBps))
                if s?.batteryPresent == true {
                    KPITile(icon: "battery.75", label: "Battery", value: Fmt.percent(s?.batteryPercent),
                            detail: batteryDetail)
                } else {
                    KPITile(icon: "bolt", label: "Power", value: Fmt.watts(s?.systemW), detail: nil)
                }
            }

            LazyVGrid(columns: [GridItem(.adaptive(minimum: 320), spacing: Theme.gap)], spacing: Theme.gap) {
                LineChartCard(title: "CPU load", caption: "percent", points: series { $0.cpu }, fixedMax: 100)
                LineChartCard(title: "Memory in use", caption: "%", points: series { $0.ram }, fixedMax: 100)
                LineChartCard(title: "Temperature", caption: "degrees C", points: series { $0.temp })
                LineChartCard(title: "Network down", caption: "bytes per second", points: series { $0.netDown })
            }

            sensorTable(s)
        }
    }

    @ViewBuilder
    private func sensorTable(_ s: LiveSample?) -> some View {
        let temps = (s?.temps ?? [:]).sorted { $0.key < $1.key }
        let fans = s?.fans ?? []
        if !temps.isEmpty || !fans.isEmpty {
            VStack(spacing: 0) {
                ForEach(fans) { fan in
                    row(name: fan.name, value: fan.rpm.map { String(format: "%.0f rpm", $0) } ?? "-")
                }
                ForEach(temps, id: \.key) { item in
                    row(name: item.key, value: Fmt.degrees(item.value))
                }
            }
            .card(grid: true, padding: 0)
        }
    }

    private func row(name: String, value: String) -> some View {
        VStack(spacing: 0) {
            HStack {
                Text(name).foregroundColor(Theme.text)
                Spacer()
                Text(value).foregroundColor(Theme.muted).monospacedDigit()
            }
            .font(Theme.body)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            Divider().overlay(Theme.border)
        }
    }
}
