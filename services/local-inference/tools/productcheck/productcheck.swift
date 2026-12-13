// Deterministic product measurements for the recipe keyframe check (runners/apple_vision_productcheck.py).
// Apple Vision only (on-device, no network, no downloaded model). Build: tools/productcheck/build.sh.
//
// usage: productcheck <reference photo> <candidate keyframe>
//        productcheck clip <reference photo> <video> <endMs>
// stdout: one JSON object (keyframe mode below; clip mode at clipMain)
//   ocr           text read in the candidate (orientations up, right, left; confidence > 0.3)
//   productFound  a foreground or salient object box was found in the candidate
//   cropDistance  smallest feature-print distance of a candidate object crop to the reference product crop (null if none)
//   fullDistance  feature-print distance of the whole candidate frame to the whole reference photo
//   box           normalised [x, y, w, h] (top-left origin) of the closest crop
import AVFoundation
import AppKit
import CoreImage
import Foundation
import Vision

func fail(_ message: String) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(2)
}

func load(_ path: String) -> CGImage? {
    guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
    let opts = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 1600] as CFDictionary
    return CGImageSourceCreateThumbnailAtIndex(src, 0, opts)  // EXIF orientation applied
}

func ocr(_ cg: CGImage) -> [String] {
    var out: [String] = []
    for o in [CGImagePropertyOrientation.up, .right, .left] {
        let r = VNRecognizeTextRequest()
        r.recognitionLevel = .accurate
        r.usesLanguageCorrection = false
        r.minimumTextHeight = 0.008
        try? VNImageRequestHandler(cgImage: cg, orientation: o).perform([r])
        for x in r.results ?? [] {
            if let t = x.topCandidates(1).first, t.confidence > 0.3 { out.append(t.string) }
        }
    }
    return out
}

/// Foreground-instance and objectness-saliency boxes, normalised, origin top-left; tiny boxes dropped.
func boxes(_ cg: CGImage) -> [CGRect] {
    var rs: [CGRect] = []
    let h = VNImageRequestHandler(cgImage: cg)
    let fg = VNGenerateForegroundInstanceMaskRequest()
    let sal = VNGenerateObjectnessBasedSaliencyImageRequest()
    try? h.perform([fg, sal])
    if let o = fg.results?.first {
        for inst in o.allInstances {
            guard let m = try? o.generateScaledMaskForImage(forInstances: [inst], from: h) else { continue }
            let w = CVPixelBufferGetWidth(m), hh = CVPixelBufferGetHeight(m)
            CVPixelBufferLockBaseAddress(m, .readOnly)
            let base = CVPixelBufferGetBaseAddress(m)!.assumingMemoryBound(to: Float32.self)
            let rowStride = CVPixelBufferGetBytesPerRow(m) / 4
            var x0 = w, y0 = hh, x1 = 0, y1 = 0
            for y in stride(from: 0, to: hh, by: 2) {
                for x in stride(from: 0, to: w, by: 2) where base[y * rowStride + x] > 0.5 {
                    x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y)
                }
            }
            CVPixelBufferUnlockBaseAddress(m, .readOnly)
            if x1 > x0 && y1 > y0 {
                rs.append(CGRect(x: Double(x0) / Double(w), y: Double(y0) / Double(hh),
                                 width: Double(x1 - x0) / Double(w), height: Double(y1 - y0) / Double(hh)))
            }
        }
    }
    for o in sal.results?.first?.salientObjects ?? [] {
        let b = o.boundingBox
        rs.append(CGRect(x: b.minX, y: 1 - b.maxY, width: b.width, height: b.height))
    }
    return rs.filter { $0.width * $0.height > 0.01 }
}

func crop(_ cg: CGImage, _ r: CGRect, pad: Double = 0.06) -> CGImage? {
    let W = Double(cg.width), H = Double(cg.height)
    let x = max(0, (r.minX - pad * r.width) * W), y = max(0, (r.minY - pad * r.height) * H)
    let w = min(W - x, r.width * (1 + 2 * pad) * W), h = min(H - y, r.height * (1 + 2 * pad) * H)
    return cg.cropping(to: CGRect(x: x, y: y, width: w, height: h))
}

func featurePrint(_ cg: CGImage) -> VNFeaturePrintObservation? {
    let r = VNGenerateImageFeaturePrintRequest()
    try? VNImageRequestHandler(cgImage: cg).perform([r])
    return r.results?.first
}


struct Measure { var ocr: [String]; var found: Bool; var crop: Float?; var full: Float; var box: CGRect; var cropImage: CGImage? }

/// Reference product crop: the object box nearest the photo centre, larger boxes preferred.
func referenceCrop(_ ref: CGImage) -> CGImage {
    let score = { (b: CGRect) in abs(b.midX - 0.5) + abs(b.midY - 0.5) - 0.5 * b.width * b.height }
    return boxes(ref).min { score($0) < score($1) }.flatMap { crop(ref, $0) } ?? ref
}

func distance(_ a: VNFeaturePrintObservation, _ b: VNFeaturePrintObservation) -> Float? {
    var d: Float = 0
    return (try? a.computeDistance(&d, to: b)) != nil ? d : nil
}

func measure(_ cand: CGImage, refFP: VNFeaturePrintObservation, refFull: VNFeaturePrintObservation, withOCR: Bool = true) -> Measure? {
    guard let candFull = featurePrint(cand), let full = distance(candFull, refFull) else { return nil }
    var best: Float? = nil
    var bestBox = CGRect.zero
    var bestCrop: CGImage? = nil
    for b in boxes(cand) {
        guard let c = crop(cand, b), let f = featurePrint(c), let d = distance(f, refFP) else { continue }
        if best == nil || d < best! { best = d; bestBox = b; bestCrop = c }
    }
    return Measure(ocr: withOCR ? ocr(cand) : [], found: best != nil, crop: best, full: full, box: bestBox, cropImage: bestCrop)
}

let round3 = { (v: Double) in (v * 1000).rounded() / 1000 }
func json(_ m: Measure) -> [String: Any] {
    [
        "ocr": m.ocr,
        "productFound": m.found,
        "cropDistance": m.crop.map { round3(Double($0)) } as Any? ?? NSNull(),
        "fullDistance": round3(Double(m.full)),
        "box": [m.box.minX, m.box.minY, m.box.width, m.box.height].map(round3),
    ]
}
func emit(_ o: [String: Any]) {
    print(String(data: try! JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]), encoding: .utf8)!)
}

func scaled(_ cg: CGImage, width: Int) -> CGImage {
    let h = Int(Double(cg.height) * Double(width) / Double(cg.width))
    let ctx = CGContext(data: nil, width: width, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.interpolationQuality = .high
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: width, height: h))
    return ctx.makeImage()!
}

/// Dense optical flow from a to b (same size): mean translation (fraction of width per step) and divergence
/// (mean radial component, positive = expanding, i.e. push-in).
func flow(_ a: CGImage, _ b: CGImage) -> (tx: Double, ty: Double, div: Double)? {
    let r = VNGenerateOpticalFlowRequest(targetedCGImage: b, options: [:])
    r.computationAccuracy = .medium
    r.outputPixelFormat = kCVPixelFormatType_TwoComponent32Float
    guard (try? VNImageRequestHandler(cgImage: a).perform([r])) != nil, let buf = r.results?.first?.pixelBuffer else { return nil }
    let w = CVPixelBufferGetWidth(buf), h = CVPixelBufferGetHeight(buf)
    CVPixelBufferLockBaseAddress(buf, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buf, .readOnly) }
    let base = CVPixelBufferGetBaseAddress(buf)!.assumingMemoryBound(to: Float32.self)
    let rowStride = CVPixelBufferGetBytesPerRow(buf) / 4
    var sx = 0.0, sy = 0.0, sd = 0.0, n = 0.0
    let cx = Double(w) / 2, cy = Double(h) / 2, norm = Double(max(w, h)) / 2
    for y in stride(from: 0, to: h, by: 4) {
        for x in stride(from: 0, to: w, by: 4) {
            let u = Double(base[y * rowStride + 2 * x]), v = Double(base[y * rowStride + 2 * x + 1])
            let rx = (Double(x) - cx) / norm, ry = (Double(y) - cy) / norm
            let rr = (rx * rx + ry * ry).squareRoot()
            sx += u; sy += v; n += 1
            if rr > 0.1 { sd += (u * rx + v * ry) / rr }
        }
    }
    return (sx / n / Double(w), sy / n / Double(w), sd / n / Double(w))
}

func frames(_ path: String, endMs: Int, step: Double) -> [(Double, CGImage)] {
    let asset = AVURLAsset(url: URL(fileURLWithPath: path))
    let gen = AVAssetImageGenerator(asset: asset)
    gen.appliesPreferredTrackTransform = true
    gen.requestedTimeToleranceBefore = .zero
    gen.requestedTimeToleranceAfter = .zero
    let dur = CMTimeGetSeconds(asset.duration)
    let end = min(dur, Double(endMs) / 1000)
    var out: [(Double, CGImage)] = []
    var t = 0.0
    while t < end - 1e-6 {
        if let cg = try? gen.copyCGImage(at: CMTime(seconds: t, preferredTimescale: 600), actualTime: nil) { out.append((t, cg)) }
        t += step
    }
    return out
}

/// Clip mode: product measures on five frames over [0, endMs), product-crop drift against the first of them, and
/// frame-to-frame feature distance and optical flow every `step` seconds.
func clipMain(_ refPath: String, _ video: String, _ endMs: Int) {
    guard let ref = load(refPath) else { fail("cannot read reference image") }
    guard let refFP = featurePrint(referenceCrop(ref)), let refFull = featurePrint(ref) else { fail("feature print unavailable") }
    let step = 1.0 / 12.0
    let all = frames(video, endMs: endMs, step: step)
    guard all.count >= 5 else { fail("too few frames in the sampled range") }
    let picks = (0..<5).map { min(all.count - 1, Int((Double($0) / 4.0 * Double(all.count - 1)).rounded())) }
    var products: [[String: Any]] = []
    var firstCrop: VNFeaturePrintObservation? = nil
    for i in picks {
        guard let m = measure(all[i].1, refFP: refFP, refFull: refFull) else { fail("feature print unavailable") }
        var o = json(m)
        o["t"] = round3(all[i].0)
        let cfp = m.cropImage.flatMap(featurePrint)
        if firstCrop == nil { firstCrop = cfp }
        o["cropDrift"] = (cfp.flatMap { c in firstCrop.flatMap { distance(c, $0) } }).map { round3(Double($0)) } as Any? ?? NSNull()
        products.append(o)
    }
    var steps: [[String: Any]] = []
    var prevFP: VNFeaturePrintObservation? = nil
    var prevSmall: CGImage? = nil
    for (t, cg) in all {
        let small = scaled(cg, width: 360)
        guard let f = featurePrint(small) else { fail("feature print unavailable") }
        if let p = prevFP, let ps = prevSmall {
            let d = distance(f, p) ?? -1
            let fl = flow(ps, small)
            steps.append(["t": round3(t), "featureDistance": round3(Double(d)),
                          "tx": fl.map { round3($0.tx * 1000) } as Any? ?? NSNull(), "ty": fl.map { round3($0.ty * 1000) } as Any? ?? NSNull(),
                          "div": fl.map { round3($0.div * 1000) } as Any? ?? NSNull()])
        }
        prevFP = f; prevSmall = small
    }
    emit(["mode": "clip", "frames": products, "steps": steps, "stepSec": round3(step), "flowUnit": "1/1000 of width per step"])
}

let args = Array(CommandLine.arguments.dropFirst())
if args.first == "clip" {
    guard args.count == 4, let endMs = Int(args[3]), endMs > 0 else { fail("usage: productcheck clip <reference> <video> <endMs>") }
    clipMain(args[1], args[2], endMs)
    exit(0)
}
guard args.count == 2 else { fail("usage: productcheck <reference> <candidate>") }
guard let ref = load(args[0]) else { fail("cannot read reference image") }
guard let cand = load(args[1]) else { fail("cannot read candidate image") }
guard let refFP = featurePrint(referenceCrop(ref)), let refFull = featurePrint(ref),
      let m = measure(cand, refFP: refFP, refFull: refFull) else { fail("feature print unavailable") }
emit(json(m))
