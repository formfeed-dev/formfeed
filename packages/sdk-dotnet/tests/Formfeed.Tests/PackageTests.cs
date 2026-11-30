using System;
using System.Buffers.Binary;
using System.IO;
using System.Text.RegularExpressions;
using Formfeed.Tests.Support;
using Xunit;

namespace Formfeed.Tests;

public sealed class PackageTests
{
    /// <summary>
    /// The files nuget.org shows for the package. Nothing packs it before a release, where a missing one would stop
    /// the NuGet job.
    /// </summary>
    [Theory]
    [InlineData("PackageIcon")]
    [InlineData("PackageReadmeFile")]
    public void The_package_carries_the_file_its_property_names(string property)
    {
        var project = File.ReadAllText(Path.Combine(Paths.Package, "src", "Formfeed", "Formfeed.csproj"));
        var name = Regex.Match(project, $"<{property}>([^<]+)</{property}>").Groups[1].Value;

        Assert.Contains($"<None Include=\"../../{name}\" Pack=\"true\" PackagePath=\"/\" />", project, StringComparison.Ordinal);
        Assert.True(File.Exists(Path.Combine(Paths.Package, name)), $"{name} is not in {Paths.Package}");
    }

    /// <summary>
    /// The icon as nuget.org wants it: a PNG of 128 by 128 pixels. Its signature holds a CR LF, which a checkout that
    /// changed line endings would have broken.
    /// </summary>
    [Fact]
    public void The_icon_is_a_png_of_128_pixels()
    {
        var png = File.ReadAllBytes(Path.Combine(Paths.Package, "icon.png"));

        Assert.Equal("89504E470D0A1A0A", Convert.ToHexString(png, 0, 8));
        Assert.Equal(128, BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(16)));
        Assert.Equal(128, BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(20)));
    }
}
