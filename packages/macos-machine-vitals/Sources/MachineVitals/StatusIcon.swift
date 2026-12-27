import AppKit

@MainActor
enum StatusIcon {
    static let healthy = makeImage(needsAttention: false)
    static let attention = makeImage(needsAttention: true)

    private static func makeImage(needsAttention: Bool) -> NSImage {
        let image = NSImage(size: NSSize(width: 22, height: 22), flipped: true) { bounds in
            guard let context = NSGraphicsContext.current?.cgContext else { return false }

            context.saveGState()
            defer { context.restoreGState() }
            context.translateBy(x: bounds.minX, y: bounds.minY)
            context.scaleBy(x: bounds.width / 24, y: bounds.height / 24)
            context.setStrokeColor(NSColor.black.cgColor)
            context.setFillColor(NSColor.black.cgColor)
            context.setLineCap(.round)
            context.setLineJoin(.round)

            context.saveGState()
            // Shift the monitor as a unit to leave room for the warning mark.
            context.translateBy(x: needsAttention ? 2.1 : 4, y: 0)
            let frame = CGRect(x: 0, y: 5.25, width: 16, height: 13.5)
            context.addPath(
                CGPath(roundedRect: frame, cornerWidth: 2.15, cornerHeight: 2.15, transform: nil))
            context.setLineWidth(1.9)
            context.strokePath()

            context.addLines(between: [
                CGPoint(x: 2.8, y: 12.2), CGPoint(x: 4.9, y: 12.2), CGPoint(x: 6.6, y: 9),
                CGPoint(x: 8.8, y: 14.8), CGPoint(x: 10.5, y: 12.2), CGPoint(x: 13.2, y: 12.2),
            ])
            context.setLineWidth(1.65)
            context.strokePath()
            context.restoreGState()

            if needsAttention {
                context.move(to: CGPoint(x: 21.8, y: 8.5))
                context.addLine(to: CGPoint(x: 21.8, y: 12.7))
                context.setLineWidth(1.9)
                context.strokePath()
                context.fillEllipse(in: CGRect(x: 20.775, y: 14.275, width: 2.05, height: 2.05))
            }

            return true
        }
        image.isTemplate = true
        return image
    }
}
