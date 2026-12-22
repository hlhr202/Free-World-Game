#!/usr/bin/env bash
set -euo pipefail

toktx_bin="${TOKTX_BIN:-toktx}"
magick_bin="${MAGICK_BIN:-magick}"
terrain_dir="${1:-assets/textures/terrain}"
encode_mode="${2:-all}"
array_tmp="$(mktemp -d)"
trap 'rm -rf "$array_tmp"' EXIT

common=(
  --t2
  --genmipmap
  --filter lanczos4
  --encode uastc
  --uastc_quality 2
  --threads 1
  --zcmp 9
  --upper_left_maps_to_s0t0
)

if [[ "$encode_mode" == "rocks" ]]; then
  moss_archive="${3:?需要提供 Moss001_1K-JPG.zip 的路径}"
  rock_family="${4:?需要提供岩石家族目录}"
  rock_source="$rock_family/source/textures/rock_moss_set_01"
  mkdir -p "$rock_family/textures"
  "$magick_bin" "${rock_source}_nor_gl_1k.jpg" "${rock_source}_rough_1k.jpg" \
    -alpha off -compose CopyOpacity -composite "PNG32:$array_tmp/rock.png"
  "$toktx_bin" "${common[@]}" --assign_oetf linear -- "$rock_family/textures/normal_roughness.ktx2" "$array_tmp/rock.png"
  unzip -qj "$moss_archive" 'Moss001_1K-JPG_NormalGL.jpg' 'Moss001_1K-JPG_Displacement.jpg' -d "$array_tmp"
  "$magick_bin" "$array_tmp/Moss001_1K-JPG_NormalGL.jpg" -resize 512x512 -channel RG -separate +channel \
    \( "$terrain_dir/moss_001.jpg" -colorspace Gray \) \
    \( "$array_tmp/Moss001_1K-JPG_Displacement.jpg" -resize 512x512 -virtual-pixel tile -blur 0x13 -level 35%,53% \) \
    -channel RGBA -combine "PNG32:$array_tmp/moss.png"
  "$toktx_bin" "${common[@]}" --assign_oetf linear -- "$terrain_dir/moss_detail.ktx2" "$array_tmp/moss.png"
fi

if [[ "$encode_mode" == "all" || "$encode_mode" == "base" ]]; then
  "$magick_bin" "$terrain_dir/rock_color.jpg" -resize 512x512 -colorspace Gray -colorspace sRGB -type TrueColor "PNG24:$array_tmp/washed-stone.png"
  "$toktx_bin" "${common[@]}" --assign_oetf srgb -- "$terrain_dir/washed_stone.ktx2" "$array_tmp/washed-stone.png"
  for layer in grass dirt_path rock; do
    "$toktx_bin" "${common[@]}" --assign_oetf srgb \
      -- "$terrain_dir/${layer}_color.ktx2" "$terrain_dir/${layer}_color.jpg"
    "$toktx_bin" "${common[@]}" --assign_oetf linear --normal_mode --normalize \
      -- "$terrain_dir/${layer}_normal_gl.ktx2" "$terrain_dir/${layer}_normal_gl.jpg"
    "$toktx_bin" "${common[@]}" --assign_oetf linear --target_type RGBA --input_swizzle rrr1 \
      -- "$terrain_dir/${layer}_roughness.ktx2" "$terrain_dir/${layer}_roughness.jpg"
  done

  normal_roughness_inputs=()
  for layer in grass dirt_path rock; do
    packed="$array_tmp/${layer}_normal_roughness.png"
    "$magick_bin" "$terrain_dir/${layer}_normal_gl.jpg" \
      "$terrain_dir/${layer}_roughness.jpg" \
      -alpha off -compose CopyOpacity -composite "PNG32:$packed"
    normal_roughness_inputs+=("$packed")
  done

  "$toktx_bin" "${common[@]}" --layers 3 --assign_oetf srgb \
    -- "$terrain_dir/terrain_albedo_array.ktx2" \
    "$terrain_dir/grass_color.jpg" \
    "$terrain_dir/dirt_path_color.jpg" \
    "$terrain_dir/rock_color.jpg"

  "$toktx_bin" "${common[@]}" --layers 3 --assign_oetf linear \
    -- "$terrain_dir/terrain_normal_roughness_array.ktx2" \
    "${normal_roughness_inputs[@]}"
fi

if [[ "$encode_mode" == "all" || "$encode_mode" == "sediment" ]]; then
  if [[ -f "$terrain_dir/coastal_sand_color.jpg" && -f "$terrain_dir/river_pebble_color.jpg" && -f "$terrain_dir/silt_mud_color.jpg" ]]; then
    sediment_normal_roughness_inputs=()
    for layer in coastal_sand river_pebble silt_mud; do
      packed="$array_tmp/${layer}_normal_roughness.png"
      "$magick_bin" "$terrain_dir/${layer}_normal_gl.jpg" \
        "$terrain_dir/${layer}_roughness.jpg" \
        -alpha off -compose CopyOpacity -composite "PNG32:$packed"
      sediment_normal_roughness_inputs+=("$packed")
    done

    "$toktx_bin" "${common[@]}" --layers 3 --assign_oetf srgb \
      -- "$terrain_dir/terrain_sediment_albedo_array.ktx2" \
      "$terrain_dir/coastal_sand_color.jpg" \
      "$terrain_dir/river_pebble_color.jpg" \
      "$terrain_dir/silt_mud_color.jpg"

    "$toktx_bin" "${common[@]}" --layers 3 --assign_oetf linear \
      -- "$terrain_dir/terrain_sediment_normal_roughness_array.ktx2" \
      "${sediment_normal_roughness_inputs[@]}"
  fi
fi
