// Built by Hari - MIT License
// Shared SwiftUI pieces: KPI tile, line chart card, usage bar, Markdown renderer.

import SwiftUI
import Charts

struct KPITile: View {
    let icon: String
    let label: String
    let value: String
    var detail: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Image(systemName: icon).font(.system(size: 12)).foregroundColor(Theme.accent)
                Text(label).font(Theme.label).foregroundColor(Theme.muted)
            }
            Text(value).font(Theme.number).foregroundColor(Theme.text).lineLimit(1).minimumScaleFactor(0.7)
            Text(detail ?? " ").font(.system(size: 12, weight: .semibold)).foregroundColor(Theme.muted).lineLimit(1)
        }
        .card()
    }
}

struct SeriesPoint: Identifiable {
    let id: Int
    let date: Date
    let value: Double
}

struct LineChartCard: View {
    let title: String
    let caption: String
    let points: [SeriesPoint]
    var fixedMax: Double? = nil

    private var upper: Double {
        if let m = fixedMax { return m }
        let peak = points.map { $0.value }.max() ?? 1
        return max(1, peak * 1.15)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.system(size: 14, weight: .semibold)).foregroundColor(Theme.text)
                Spacer()
                Text(caption).font(Theme.label).foregroundColor(Theme.muted)
            }
            if points.count < 2 {
                Text("Collecting data...").font(Theme.label).foregroundColor(Theme.muted)
                    .frame(maxWidth: .infinity, minHeight: 110)
            } else {
                Chart(points) { p in
                    AreaMark(x: .value("Time", p.date), y: .value("Value", p.value))
                        .interpolationMethod(.monotone)
                        .foregroundStyle(LinearGradient(colors: [Theme.accent.opacity(0.34), Theme.accent.opacity(0)],
                                                        startPoint: .top, endPoint: .bottom))
                    LineMark(x: .value("Time", p.date), y: .value("Value", p.value))
                        .interpolationMethod(.monotone)
                        .foregroundStyle(Theme.accent)
                        .lineStyle(StrokeStyle(lineWidth: 2.2, lineCap: .round, lineJoin: .round))
                }
                .chartYScale(domain: 0...upper)
                .chartXAxis(.hidden)
                .chartYAxis {
                    AxisMarks(position: .leading) { _ in
                        AxisGridLine().foregroundStyle(Theme.border.opacity(0.6))
                        AxisValueLabel().foregroundStyle(Theme.muted)
                    }
                }
                .frame(height: 110)
                .shadow(color: Theme.accent.opacity(0.25), radius: 4)
            }
        }
        .card(grid: true)
    }
}

struct UsageBar: View {
    let fraction: Double
    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.surface2)
                Capsule().fill(Theme.accent)
                    .frame(width: max(4, geo.size.width * CGFloat(min(max(fraction, 0), 1))))
            }
        }
        .frame(height: 8)
    }
}

/// Renders the output of MarkdownBlocks.parse.
struct MarkdownView: View {
    let text: String

    private func inline(_ s: String) -> Text {
        if let attributed = try? AttributedString(markdown: s) {
            return Text(attributed)
        }
        return Text(s)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(MarkdownBlocks.parse(text).enumerated()), id: \.offset) { _, block in
                switch block {
                case .heading(let level, let t):
                    Text(t)
                        .font(.system(size: level == 1 ? 20 : 16, weight: .bold))
                        .foregroundColor(Theme.text)
                        .padding(.top, level == 1 ? 0 : 6)
                case .bullet(let t):
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("\u{2022}").foregroundColor(Theme.accent)
                        inline(t).foregroundColor(Theme.text)
                    }
                case .numbered(let n, let t):
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("\(n).").foregroundColor(Theme.accent).monospacedDigit()
                        inline(t).foregroundColor(Theme.text)
                    }
                case .paragraph(let t):
                    inline(t).foregroundColor(Theme.text)
                }
            }
        }
        .font(.system(size: 14))
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }
}
