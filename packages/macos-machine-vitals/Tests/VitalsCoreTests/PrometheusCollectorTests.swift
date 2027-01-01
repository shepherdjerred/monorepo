import Foundation
import Testing

@testable import VitalsCore

@Test func prometheusSnapshotUsesCurrentScrapeAndKeepsMissingValuesUnknown() async throws {
    let collector = PrometheusCollector { request in
        #expect(request.url?.path == "/api/v1/query")
        #expect(request.httpMethod == "POST")
        let form = String(bytes: request.httpBody ?? Data(), encoding: .utf8)?
            .removingPercentEncoding
        #expect(form?.contains(#"job="node-exporter",node="torvalds""#) == true)
        #expect(
            form?.contains("and on (node,instance,pod,device) (node_disk_read_bytes_total{") == true
        )
        #expect(
            form?.contains("and on (node,instance,pod,device) (node_network_receive_bytes_total{")
                == true
        )
        return Data(
            #"""
            {"status":"success","data":{"resultType":"vector","result":[
              {"metric":{"vital":"exporter","instance":"i1","pod":"old"},"value":[1010,"995"]},
              {"metric":{"vital":"exporter","instance":"i2","pod":"new"},"value":[1010,"1000"]},
              {"metric":{"vital":"cpu","instance":"i1","pod":"old"},"value":[1010,"5"]},
              {"metric":{"vital":"cpu","instance":"i2","pod":"new"},"value":[1010,"42"]},
              {"metric":{"vital":"memoryTotal","instance":"i2","pod":"new"},"value":[1010,"1000"]},
              {"metric":{"vital":"memoryAvailable","instance":"i2","pod":"new"},"value":[1010,"250"]},
              {"metric":{"vital":"volumeTotal","instance":"i2","pod":"new","resource":"/var"},
               "value":[1010,"2000"]},
              {"metric":{"vital":"volumeFree","instance":"i2","pod":"new","resource":"/var"},
               "value":[1010,"400"]},
              {"metric":{"vital":"diskRead","instance":"i2","pod":"new","resource":"nvme0n1"},
               "value":[1010,"56"]},
              {"metric":{"vital":"diskLatency","instance":"i2","pod":"new","resource":"nvme0n1"},
               "value":[1010,"NaN"]},
              {"metric":{"vital":"receive","instance":"i2","pod":"new","resource":"eno1"},
               "value":[1010,"170"]},
              {"metric":{"vital":"receive","instance":"i2","pod":"new","resource":"tailscale0"},
               "value":[1010,"100"]}
            ]}}
            """#.utf8
        )
    }
    let latest = try await collector.sample(.torvalds)
    #expect(latest.sampledAt == Date(timeIntervalSince1970: 1_000))
    #expect(latest.cpu == 42)
    #expect(latest.memory?.used == 750)
    #expect(latest.fullestVolume?.capacity.percent == 80)
    #expect(latest.disks.first?.name == "nvme0n1")
    #expect(latest.disks.first?.read == 56)
    #expect(latest.disks.first?.write == nil)
    #expect(latest.disks.first?.latency == nil)
    #expect(latest.interfaces.map(\.name) == ["eno1", "tailscale0"])
    #expect(latest.historyPoint.receive == 170)
}

@Test func prometheusSnapshotRejectsStaleScrapes() async {
    let collector = PrometheusCollector { _ in
        Data(
            #"""
            {"status":"success","data":{"resultType":"vector","result":[
              {"metric":{"vital":"exporter","instance":"i","pod":"p"},"value":[1010,"919"]},
              {"metric":{"vital":"cpu","instance":"i","pod":"p"},"value":[1010,"42"]}
            ]}}
            """#.utf8
        )
    }
    do {
        _ = try await collector.sample(.liskov)
        Issue.record("Stale scrape returned a snapshot")
    } catch {
        #expect(
            error.localizedDescription == "The latest Prometheus scrape is over 90 seconds old.")
    }
}

@Test func prometheusHistoryAlignsSeriesAndPreservesGaps() async throws {
    let collector = PrometheusCollector(
        transport: { request in
            #expect(request.url?.path == "/api/v1/query_range")
            let form = String(bytes: request.httpBody ?? Data(), encoding: .utf8) ?? ""
            #expect(form.contains("&start=300&end=86700&step=300"))
            return Data(
                #"""
                {"status":"success","data":{"resultType":"matrix","result":[
                  {"metric":{"vital":"cpu"},"values":[[300,"12"],[900,"0"]]},
                  {"metric":{"vital":"memoryPercent"},"values":[[600,"45"]]},
                  {"metric":{"vital":"receive"},"values":[[300,"+Inf"]]}
                ]}}
                """#.utf8
            )
        },
        now: { Date(timeIntervalSince1970: 86_712) }
    )
    let history = try await collector.history(.liskov)
    #expect(history.count == 289)
    #expect(history.first?.sampledAt == Date(timeIntervalSince1970: 300))
    #expect(history.last?.sampledAt == Date(timeIntervalSince1970: 86_700))
    #expect(history[0].cpu == 12)
    #expect(history[0].memory == nil)
    #expect(history[0].receive == nil)
    #expect(history[1].cpu == nil)
    #expect(history[1].memory == 45)
    #expect(history[2].cpu == 0)
}

@Test func prometheusPodReadingsFollowTheCurrentPodUID() async throws {
    let collector = PrometheusCollector { _ in
        Data(
            #"""
            {"status":"success","data":{"resultType":"vector","result":[
              {"metric":{"vital":"podExporter"},"value":[1010,"1005"]},
              {"metric":{"vital":"pod","namespace":"ci","pod":"worker","uid":"old"},
               "value":[1010,"995"]},
              {"metric":{"vital":"pod","namespace":"ci","pod":"worker","uid":"new"},
               "value":[1010,"1005"]},
              {"metric":{"vital":"pod","namespace":"ci","pod":"init","uid":"init"},
               "value":[1010,"1005"]},
              {"metric":{"vital":"podCPU","namespace":"ci","pod":"worker","uid":"old"},
               "value":[1010,"1.25"]},
              {"metric":{"vital":"podMemory","namespace":"ci","pod":"worker","uid":"new"},
               "value":[1010,"2048"]}
            ]}}
            """#.utf8
        )
    }
    let pods = try await collector.workloads(.liskov)
    #expect(pods.map(\.id) == ["ci/init", "ci/worker"])
    #expect(pods.first?.memory == nil)
    #expect(pods.last?.cpu == nil)
    #expect(pods.last?.memory == 2_048)
}
