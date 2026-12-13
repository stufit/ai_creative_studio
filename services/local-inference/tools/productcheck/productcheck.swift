// Deterministic product measurements for the recipe keyframe check (runners/apple_vision_productcheck.py).
// Apple Vision only (on-device, no network, no downloaded model). Build: tools/productcheck/build.sh.
//
// usage: productcheck <reference photo> <candidate keyframe>
// stdout: one JSON object
//   ocr           text read in the candidate (orientations up, right, left; confidence > 0.3)
//   productFound  a foreground or salient object box was found in the candidate
//   cropDistance  smallest feature-print distance of a candidate object crop to the reference product crop (null if none)
//   fullDistance  feature-print distance of the whole candidate frame to the whole reference photo
//   box           normalised [x, y, w, h] (top-left origin) of the closest crop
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

let args = Array(CommandLine.arguments.dropFirst())
guard args.count == 2 else { fail("usage: productcheck <reference> <candidate>") }
guard let ref = load(args[0]) else { fail("cannot read reference image") }
guard let cand = load(args[1]) else { fail("cannot read candidate image") }

// Reference product crop: the object box nearest the photo centre, larger boxes preferred.
let score = { (b: CGRect) in abs(b.midX - 0.5) + abs(b.midY - 0.5) - 0.5 * b.width * b.height }
let refCrop = boxes(ref).min { score($0) < score($1) }.flatMap { crop(ref, $0) } ?? ref
guard let refFP = featurePrint(refCrop), let refFull = featurePrint(ref), let candFull = featurePrint(cand) else {
    fail("feature print unavailable")
}
var best: Float? = nil
var bestBox = CGRect.zero
for b in boxes(cand) {
    guard let c = crop(cand, b), let f = featurePrint(c) else { continue }
    var d: Float = 0
    if (try? f.computeDistance(&d, to: refFP)) != nil, best == nil || d < best! { best = d; bestBox = b }
}
var full: Float = 0
do { try candFull.computeDistance(&full, to: refFull) } catch { fail("distance unavailable") }

let round3 = { (v: Double) in (v * 1000).rounded() / 1000 }
let out: [String: Any] = [
    "ocr": ocr(cand),
    "productFound": best != nil,
    "cropDistance": best.map { round3(Double($0)) } as Any? ?? NSNull(),
    "fullDistance": round3(Double(full)),
    "box": [bestBox.minX, bestBox.minY, bestBox.width, bestBox.height].map(round3),
]
print(String(data: try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]), encoding: .utf8)!)
