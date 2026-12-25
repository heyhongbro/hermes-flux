import UIKit
import Capacitor
import WebKit

private final class FluxBridgeViewController: CAPBridgeViewController {
    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        if let data = try? JSONSerialization.data(withJSONObject: Locale.preferredLanguages),
           let json = String(data: data, encoding: .utf8) {
            let source = "window.__hermesNativeSystemLocales = \(json);"
            let script = WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            configuration.userContentController.addUserScript(script)
        }
        return super.webView(with: frame, configuration: configuration)
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
#if DEBUG && targetEnvironment(simulator)
    private var simulatorE2EBridge: IosSimulatorE2EBridge?
#endif

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        let bridgeVC = FluxBridgeViewController()
        window?.rootViewController = bridgeVC
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)

#if DEBUG && targetEnvironment(simulator)
        if let rawBridgeUrl = ProcessInfo.processInfo.environment["FLUX_IOS_E2E_BRIDGE_URL"],
           rawBridgeUrl.hasPrefix("http://127.0.0.1:"),
           let bridgeUrl = URL(string: rawBridgeUrl) {
            let runner = IosSimulatorE2EBridge(baseUrl: bridgeUrl, bridgeVC: bridgeVC)
            simulatorE2EBridge = runner
            runner.start()
        }
#endif
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

#if DEBUG && targetEnvironment(simulator)
private final class IosSimulatorE2EBridge {
    private let baseUrl: URL
    private weak var bridgeVC: CAPBridgeViewController?
    private let session: URLSession
    private var stopped = false

    init(baseUrl: URL, bridgeVC: CAPBridgeViewController) {
        self.baseUrl = baseUrl
        self.bridgeVC = bridgeVC
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 10
        cfg.timeoutIntervalForResource = 30
        self.session = URLSession(configuration: cfg)
    }

    func start() {
        DispatchQueue.global(qos: .utility).async { [weak self] in
            self?.pollLoop()
        }
    }

    private func pollLoop() {
        let nextUrl = baseUrl.appendingPathComponent("next")
        while !stopped {
            let sem = DispatchSemaphore(value: 0)
            var command: [String: Any]?
            let task = session.dataTask(with: nextUrl) { data, resp, _ in
                if let http = resp as? HTTPURLResponse,
                   http.statusCode == 200,
                   let data,
                   let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    command = json
                }
                sem.signal()
            }
            task.resume()
            _ = sem.wait(timeout: .now() + 12)

            guard let cmd = command,
                  let cmdId = cmd["id"] as? String,
                  let script = cmd["script"] as? String else {
                Thread.sleep(forTimeInterval: 0.08)
                continue
            }

            let evalSem = DispatchSemaphore(value: 0)
            DispatchQueue.main.async { [weak self] in
                guard let self else {
                    evalSem.signal()
                    return
                }
                self.evaluateWithRetry(id: cmdId, script: script, attemptsLeft: 40) { payload in
                    self.postResult(payload: payload) {
                        evalSem.signal()
                    }
                }
            }
            _ = evalSem.wait(timeout: .now() + 65)
        }
    }

    private func evaluateWithRetry(
        id: String,
        script: String,
        attemptsLeft: Int,
        completion: @escaping ([String: Any]) -> Void
    ) {
        guard let webView = bridgeVC?.webView else {
            if attemptsLeft > 0 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
                    self?.evaluateWithRetry(id: id, script: script, attemptsLeft: attemptsLeft - 1, completion: completion)
                }
            } else {
                completion(["id": id, "ok": false, "error": "WKWebView not initialized"])
            }
            return
        }

        webView.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let val):
                if let str = val as? String {
                    completion(["id": id, "ok": true, "rawJson": str])
                } else {
                    completion(["id": id, "ok": true, "rawJson": "null"])
                }
            case .failure(let err):
                completion(["id": id, "ok": false, "error": err.localizedDescription])
            }
        }
    }

    private func postResult(payload: [String: Any], done: @escaping () -> Void) {
        var req = URLRequest(url: baseUrl.appendingPathComponent("result"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)
        session.dataTask(with: req) { _, _, _ in
            done()
        }.resume()
    }
}
#endif
