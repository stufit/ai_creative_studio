// Product cut-out with the macOS Vision framework (VNGenerateForegroundInstanceMaskRequest, macOS 14+).
// The model ships with the operating system: nothing is downloaded and no third-party weights are used.
//
// usage: swift cutout.swift <input.jpg> <out-dir> [instance-index|auto]
// Writes <out-dir>/<name>.cutout.png (RGBA, cropped to the subject + margin, no metadata),
//        <out-dir>/<name>.mask.png   (8-bit greyscale, full frame, white = product),
//        <out-dir>/<name>.report.json (instances, chosen instance, coverage, bbox).
// "auto" picks the instance whose bounding box contains the image centre column, else the largest.
import AppKit
import CoreImage
import Foundation
import Vision

func fail(_ m: String) -> Never { FileHandle.standardError.write((m + "\n").data(using: .utf8)!); exit(2) }
let args = CommandLine.arguments
guard args.count >= 3 else { fail("usage: cutout.swift <input> <out-dir> [index|auto]") }
let input = URL(fileURLWithPath: args[1]), outDir = URL(fileURLWithPath: args[2], isDirectory: true)
let pick = args.count > 3 ? args[3] : "auto"
let name = input.deletingPathExtension().lastPathComponent
try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

guard let ci = CIImage(contentsOf: input, options: [.applyOrientationProperty: true]) else { fail("cannot read \(input.path)") }
let handler = VNImageRequestHandler(ciImage: ci, options: [:])
let req = VNGenerateForegroundInstanceMaskRequest()
do { try handler.perform([req]) } catch { fail("vision failed: \(error)") }
guard let obs = req.results?.first else { fail("no foreground instance found") }
let all = Array(obs.allInstances).sorted()
guard !all.isEmpty else { fail("no foreground instance found") }

let W = Int(ci.extent.width), H = Int(ci.extent.height)
let ctx = CIContext(options: [.workingColorSpace: CGColorSpace(name: CGColorSpace.sRGB)!])

// Per-instance mask (scaled to the image) → bbox and pixel coverage.
struct Inst { let index: Int; let bbox: CGRect; let coverage: Double; let buffer: CVPixelBuffer }
var insts: [Inst] = []
for i in all {
  guard let buf = try? obs.generateScaledMaskForImage(forInstances: IndexSet(integer: i), from: handler) else { continue }
  CVPixelBufferLockBaseAddress(buf, .readOnly)
  let bw = CVPixelBufferGetWidth(buf), bh = CVPixelBufferGetHeight(buf), stride = CVPixelBufferGetBytesPerRow(buf)
  let base = CVPixelBufferGetBaseAddress(buf)!.assumingMemoryBound(to: Float32.self)
  var minX = bw, minY = bh, maxX = -1, maxY = -1, n = 0
  for y in 0..<bh { let row = base + y * stride / 4; for x in 0..<bw where row[x] > 0.5 { n += 1; minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y) } }
  CVPixelBufferUnlockBaseAddress(buf, .readOnly)
  if n == 0 { continue }
  insts.append(Inst(index: i, bbox: CGRect(x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1), coverage: Double(n) / Double(bw * bh), buffer: buf))
}
guard !insts.isEmpty else { fail("empty instance masks") }
let chosen: Inst
if let k = Int(pick) { guard let c = insts.first(where: { $0.index == k }) else { fail("instance \(k) not found") }; chosen = c }
else {
  let cx = CGFloat(W) / 2
  chosen = insts.filter { $0.bbox.minX <= cx && $0.bbox.maxX >= cx }.max(by: { $0.coverage < $1.coverage }) ?? insts.max(by: { $0.coverage < $1.coverage })!
}

// Mask image (top-left origin rows in the pixel buffer) and the cut-out.
let maskCI = CIImage(cvPixelBuffer: chosen.buffer)
let cut = ci.applyingFilter("CIBlendWithMask", parameters: [kCIInputBackgroundImageKey: CIImage.empty(), kCIInputMaskImageKey: maskCI])
let margin = 24.0
// Pixel-buffer rows run top→bottom; CoreImage y runs bottom→top.
let b = chosen.bbox
let crop = CGRect(x: max(0, b.minX - margin), y: max(0, CGFloat(H) - b.maxY - margin), width: min(CGFloat(W), b.width + 2 * margin), height: min(CGFloat(H), b.height + 2 * margin)).intersection(ci.extent)
let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
func writePNG(_ img: CIImage, _ rect: CGRect, _ url: URL, grey: Bool) {
  guard let cg = ctx.createCGImage(img, from: rect, format: grey ? .L8 : .RGBA8, colorSpace: grey ? CGColorSpaceCreateDeviceGray() : srgb) else { fail("render failed") }
  let rep = NSBitmapImageRep(cgImage: cg)
  guard let data = rep.representation(using: .png, properties: [:]) else { fail("png encode failed") }
  try! data.write(to: url)
}
let cutURL = outDir.appendingPathComponent("\(name).cutout.png"), maskURL = outDir.appendingPathComponent("\(name).mask.png")
writePNG(cut, crop, cutURL, grey: false)
writePNG(maskCI, maskCI.extent, maskURL, grey: true)
let report: [String: Any] = [
  "method": "Apple Vision VNGenerateForegroundInstanceMaskRequest (macOS built-in, no downloaded weights)",
  "input": input.lastPathComponent, "width": W, "height": H,
  "instances": insts.map { ["index": $0.index, "coverage": $0.coverage, "bbox": [$0.bbox.minX, $0.bbox.minY, $0.bbox.width, $0.bbox.height]] },
  "chosen": chosen.index, "pick": pick, "crop": [crop.minX, CGFloat(H) - crop.maxY, crop.width, crop.height],
  "cutout": cutURL.lastPathComponent, "mask": maskURL.lastPathComponent,
]
try! JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]).write(to: outDir.appendingPathComponent("\(name).report.json"))
print(String(data: try! JSONSerialization.data(withJSONObject: report, options: [.sortedKeys]), encoding: .utf8)!)
