import { createContext, useContext, useState, useEffect, useMemo, useCallback } from "react"
import { Image as RNImage } from 'react-native'
import { authAPI, userAPI } from '../../api/food'
import { normalizeImageUrl } from '../utils/common'
import { localStore } from '../../lib/storage';
import { events } from '../../lib/events';
import { useFoodFeatures } from "../../lib/foodFeatures"
const debugLog = (...args) => {}
const debugWarn = (...args) => {}
const debugError = (...args) => {}


const ProfileContext = createContext(null)
const USER_SESSION_PREFERENCE_KEYS = ["userVegMode", "userVegModeOption", "userOrderType", "food-under-250-filters"]

export function ProfileProvider({ children }) {
  const getAddressId = (address) => address?.id || address?._id || null
  const normalizeAddressLabel = (label) => {
    const normalized = String(label || "").trim().toLowerCase()
    if (normalized === "home") return "Home"
    if (normalized === "office" || normalized === "work") return "Office"
    return "Other"
  }
  const normalizeAddress = (address) => {
    if (!address || typeof address !== "object") return null
    const id = getAddressId(address)
    return {
      ...address,
      label: normalizeAddressLabel(address.label),
      ...(id ? { id: String(id) } : {}),
    }
  }
  const dedupeAddressesByLabel = (addressList = []) => {
    const addressMap = new Map()
    addressList.forEach((addr, index) => {
      const normalizedAddress = normalizeAddress(addr)
      if (!normalizedAddress) return
      const key = normalizedAddress.label || getAddressId(normalizedAddress) || index
      // Keep latest address for each label so newly saved Home/Work/Other is visible immediately
      addressMap.set(key, normalizedAddress)
    })
    return Array.from(addressMap.values())
  }
  const [userProfile, setUserProfile] = useState(() => {
    const userStr = localStore.getItem("user_user")
    if (userStr) {
      try {
        return JSON.parse(userStr)
      } catch (e) {
        debugError("Error parsing user_user from localStore:", e)
      }
    }
    const saved = localStore.getItem("userProfile")
    if (saved) {
      try {
        return JSON.parse(saved)
      } catch (e) {
        debugError("Error parsing userProfile from localStore:", e)
      }
    }
    return null
  })
  
  const [loading, setLoading] = useState(true)

  const [addresses, setAddresses] = useState(() => {
    const saved = localStore.getItem("userAddresses")
    return saved ? JSON.parse(saved) : []
  })

  const [paymentMethods, setPaymentMethods] = useState(() => {
    const saved = localStore.getItem("userPaymentMethods")
    return saved ? JSON.parse(saved) : []
  })

  const [favorites, setFavorites] = useState(() => {
    const saved = localStore.getItem("userFavorites")
    return saved ? JSON.parse(saved) : []
  })

  // Dish favorites state - stored in localStore for persistence
  const [dishFavorites, setDishFavorites] = useState(() => {
    const saved = localStore.getItem("userDishFavorites")
    return saved ? JSON.parse(saved) : []
  })

  // VegMode state - stored in localStore for persistence
  const [vegMode, setVegMode] = useState(() => {
    const saved = localStore.getItem("userVegMode")
    // Default to false (OFF) if not set
    return saved !== null ? saved === "true" : false
  })

  // Veg filter scope: "all" restaurants (veg dishes only) vs "pure-veg" restaurants only
  const [vegModeOption, setVegModeOptionState] = useState(() => {
    try {
      const saved = localStore.getItem("userVegModeOption")
      return saved === "pure-veg" ? "pure-veg" : "all"
    } catch {
      return "all"
    }
  })

  const setVegModeOption = useCallback((next) => {
    const normalized = next === "pure-veg" ? "pure-veg" : "all"
    try {
      localStore.setItem("userVegModeOption", normalized)
    } catch {
      // ignore
    }
    setVegModeOptionState(normalized)
  }, [])

  // orderType state - stored in localStore for persistence
  // Takeaway / dining switched off in Global admin -> Developer: a saved order
  // type of that kind reads as delivery, so carts and checkout never send it.
  const foodFeatures = useFoodFeatures();
  const [storedOrderType, _setOrderType] = useState(() => {
    const saved = localStore.getItem("userOrderType")
    return (saved && ["delivery", "dining", "takeaway"].includes(saved)) ? saved : "delivery"
  })
  const orderType = foodFeatures[storedOrderType] === false ? "delivery" : storedOrderType

  // Helper to check if authenticated
  const isAuthenticated = useMemo(() => {
    return localStore.getItem("user_authenticated") === "true" || !!localStore.getItem("user_accessToken")
  }, [userProfile])

  // Save to localStore whenever userProfile, addresses or paymentMethods change
  useEffect(() => {
    if (userProfile || isAuthenticated) {
      localStore.setItem("userProfile", JSON.stringify(userProfile))
    }
  }, [userProfile, isAuthenticated])

  useEffect(() => {
    if (addresses.length > 0 || isAuthenticated) {
      localStore.setItem("userAddresses", JSON.stringify(addresses))
    }
  }, [addresses, isAuthenticated])

  useEffect(() => {
    if (paymentMethods.length > 0 || isAuthenticated) {
      localStore.setItem("userPaymentMethods", JSON.stringify(paymentMethods))
    }
  }, [paymentMethods, isAuthenticated])

  useEffect(() => {
    if (favorites.length > 0 || isAuthenticated) {
      localStore.setItem("userFavorites", JSON.stringify(favorites))
    }
  }, [favorites, isAuthenticated])

  useEffect(() => {
    if (dishFavorites.length > 0 || isAuthenticated) {
      localStore.setItem("userDishFavorites", JSON.stringify(dishFavorites))
    }
  }, [dishFavorites, isAuthenticated])

  useEffect(() => {
    if (isAuthenticated) {
      localStore.setItem("userVegMode", vegMode.toString())
    }
  }, [vegMode, isAuthenticated])

  useEffect(() => {
    if (isAuthenticated) {
      localStore.setItem("userVegModeOption", vegModeOption)
    }
  }, [vegModeOption, isAuthenticated])

  // Wrap setOrderType to SYNCHRONOUSLY save to localStore before React re-render
  const setOrderType = (newType) => {
    if (["delivery", "dining", "takeaway"].includes(newType) && foodFeatures[newType] !== false) {
      localStore.setItem("userOrderType", newType)
      _setOrderType(newType)
    }
  }

  // Fetch user profile and addresses from API on mount and when authentication changes
  useEffect(() => {
    const fetchUserProfile = async () => {
      // Check if user is authenticated
      const isAuthenticated = localStore.getItem("user_authenticated") === "true" || 
                             localStore.getItem("user_accessToken")
      
      if (!isAuthenticated) {
        setUserProfile(null)
        setAddresses([])
        setPaymentMethods([])
        setFavorites([])
        setDishFavorites([])
        setVegMode(false)
        setVegModeOptionState("all")
        USER_SESSION_PREFERENCE_KEYS.forEach((key) => {
          localStore.removeItem(key)
        })
        setLoading(false)
        return
      }

      try {
        setLoading(true)
        
        // Fetch user profile
        const response = await authAPI.getCurrentUser()
        const userData = response?.data?.data?.user || response?.data?.user || response?.data
        
        if (userData) {
          setUserProfile((prev) => {
            // Background pre-fetching for smooth avatar transition
            if (prev?.localImagePreview && userData.profileImage) {
              RNImage.prefetch(normalizeImageUrl(userData.profileImage)).then(() => {
                setUserProfile((current) => {
                  if (current?.profileImage === userData.profileImage && current?.localImagePreview) {
                    const cleaned = {
                      ...current,
                      localImagePreview: undefined
                    };
                    localStore.setItem("user_user", JSON.stringify(cleaned));
                    localStore.setItem("userProfile", JSON.stringify(cleaned));
                    return cleaned;
                  }
                  return current;
                });
              }).catch(() => {});
            }

            const mergedData = {
              ...userData,
              localImagePreview: prev?.localImagePreview
            };
            // Update localStore
            localStore.setItem("user_user", JSON.stringify(mergedData));
            localStore.setItem("userProfile", JSON.stringify(mergedData));
            return mergedData;
          });
        }

        // Fetch addresses
        try {
          const addressesResponse = await userAPI.getAddresses()
          const addressesData = addressesResponse?.data?.data?.addresses || addressesResponse?.data?.addresses || []
          const normalizedAddresses = dedupeAddressesByLabel(addressesData)
          setAddresses(normalizedAddresses)
          localStore.setItem("userAddresses", JSON.stringify(normalizedAddresses))
        } catch (addressError) {
          debugError("Error fetching addresses:", addressError)
          // Try to load from localStore as fallback
          const saved = localStore.getItem("userAddresses")
          if (saved) {
            try {
              setAddresses(dedupeAddressesByLabel(JSON.parse(saved)))
            } catch (e) {
              debugError("Error parsing saved addresses:", e)
            }
          }
        }
      } catch (error) {
        // Silently handle error - use existing profile from localStore
        debugError("Error fetching user profile:", error)
        // Try to load from localStore as fallback
        const saved = localStore.getItem("userAddresses")
        if (saved) {
          try {
            setAddresses(dedupeAddressesByLabel(JSON.parse(saved)))
          } catch (e) {
            debugError("Error parsing saved addresses:", e)
          }
        }
      } finally {
        setLoading(false)
      }
    }

    fetchUserProfile()
    
    // Listen for auth changes
    const handleAuthChange = () => {
      fetchUserProfile()
    }
    
    events.on("userAuthChanged", handleAuthChange)
    
    return () => {
      events.off("userAuthChanged", handleAuthChange)
    }
  }, [])

  // Address functions - memoized with useCallback
  const addAddress = useCallback(async (address) => {
    try {
      const response = await userAPI.addAddress(address)
      const newAddress = response?.data?.data?.address || response?.data?.address
      
      if (newAddress) {
        const normalizedNewAddress = normalizeAddress(newAddress)
        setAddresses((prev) => {
          const filtered = prev.filter(
            (addr) => normalizeAddressLabel(addr?.label) !== normalizeAddressLabel(normalizedNewAddress?.label)
          )
          const updated = dedupeAddressesByLabel([...filtered, normalizedNewAddress])
          localStore.setItem("userAddresses", JSON.stringify(updated))
          return updated
        })
        return normalizedNewAddress
      }
    } catch (error) {
      debugError("Error adding address:", error)
      throw error
    }
  }, [])

  const updateAddress = useCallback(async (id, updatedAddress) => {
    try {
      const response = await userAPI.updateAddress(id, updatedAddress)
      const updatedAddr = response?.data?.data?.address || response?.data?.address
      
      if (updatedAddr) {
        const normalizedUpdatedAddress = normalizeAddress(updatedAddr)
        setAddresses((prev) => {
          const updated = dedupeAddressesByLabel(
            prev.map((addr) => (String(getAddressId(addr)) === String(id) ? normalizedUpdatedAddress : normalizeAddress(addr)))
          )
          localStore.setItem("userAddresses", JSON.stringify(updated))
          return updated
        })
        return normalizedUpdatedAddress
      }
    } catch (error) {
      debugError("Error updating address:", error)
      throw error
    }
  }, [])

  const deleteAddress = useCallback(async (id) => {
    try {
      await userAPI.deleteAddress(id)
      setAddresses((prev) => {
        const newAddresses = prev.filter((addr) => String(getAddressId(addr)) !== String(id))
        localStore.setItem("userAddresses", JSON.stringify(newAddresses))
        return newAddresses
      })
    } catch (error) {
      debugError("Error deleting address:", error)
      throw error
    }
  }, [])

  const setDefaultAddress = useCallback(async (id) => {
    // Optimistic UI update first
    setAddresses((prev) => {
      const updatedAddresses = prev.map((addr) => ({
        ...addr,
        isDefault: String(getAddressId(addr)) === String(id),
      }))

      const selectedAddress =
        updatedAddresses.find((addr) => addr.isDefault) || updatedAddresses[0]

      let syncedLocation = null;
      if (selectedAddress) {
        const coordinates = selectedAddress?.location?.coordinates
        const lngFromCoords =
          Array.isArray(coordinates) && coordinates.length >= 2
            ? Number(coordinates[0])
            : null
        const latFromCoords =
          Array.isArray(coordinates) && coordinates.length >= 2
            ? Number(coordinates[1])
            : null
        const lat = Number(
          Number.isFinite(latFromCoords)
            ? latFromCoords
            : selectedAddress?.latitude ?? selectedAddress?.lat,
        )
        const lng = Number(
          Number.isFinite(lngFromCoords)
            ? lngFromCoords
            : selectedAddress?.longitude ?? selectedAddress?.lng,
        )

        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          let existingLocation = {}
          try {
            const raw = localStore.getItem("userLocation")
            existingLocation = raw ? JSON.parse(raw) || {} : {}
          } catch {
            existingLocation = {}
          }

          const parts = [
            selectedAddress?.additionalDetails,
            selectedAddress?.street,
            selectedAddress?.city,
            selectedAddress?.state,
            selectedAddress?.zipCode,
          ].filter(Boolean)

          const resolvedAddress =
            parts.length > 0
              ? parts.join(", ")
              : selectedAddress?.formattedAddress || selectedAddress?.address || ""

          syncedLocation = {
            ...existingLocation,
            latitude: lat,
            longitude: lng,
            area:
              selectedAddress?.additionalDetails ||
              selectedAddress?.street ||
              selectedAddress?.area ||
              existingLocation?.area ||
              "",
            city: selectedAddress?.city || existingLocation?.city || "",
            state: selectedAddress?.state || existingLocation?.state || "",
            address: resolvedAddress || existingLocation?.address || "",
            formattedAddress:
              resolvedAddress || existingLocation?.formattedAddress || "",
          }
        }
      }

      // Defer side effects to avoid "updating component while rendering another" error
      setTimeout(() => {
        localStore.setItem("userAddresses", JSON.stringify(updatedAddresses))
        localStore.setItem("deliveryAddressMode", "saved")
        events.emit("deliveryAddressModeUpdated")

        if (syncedLocation) {
          localStore.setItem("userLocation", JSON.stringify(syncedLocation))
          events.emit("userLocationUpdated", { location: syncedLocation })
        }
      }, 0)

      return updatedAddresses
    })

    try {
      await userAPI.setDefaultAddress(id)
    } catch (error) {
      debugError("Error setting default address:", error)
      // Keep UI stable even if backend call fails
    }
  }, [])

  const getDefaultAddress = useCallback(() => {
    return addresses.find((addr) => addr.isDefault) || addresses[0] || null
  }, [addresses])

  // Payment method functions - memoized with useCallback
  const addPaymentMethod = useCallback((payment) => {
    setPaymentMethods((prev) => {
      const newPayment = {
        ...payment,
        id: Date.now().toString(),
        isDefault: prev.length === 0 ? true : false,
      }
      return [...prev, newPayment]
    })
  }, [])

  const updatePaymentMethod = useCallback((id, updatedPayment) => {
    setPaymentMethods((prev) =>
      prev.map((pm) => (pm.id === id ? { ...pm, ...updatedPayment } : pm))
    )
  }, [])

  const deletePaymentMethod = useCallback((id) => {
    setPaymentMethods((prev) => {
      const paymentToDelete = prev.find((pm) => pm.id === id)
      const newPayments = prev.filter((pm) => pm.id !== id)
      
      // If deleting default, set first remaining as default
      if (paymentToDelete?.isDefault && newPayments.length > 0) {
        newPayments[0].isDefault = true
      }
      
      return newPayments
    })
  }, [])

  const setDefaultPaymentMethod = useCallback((id) => {
    setPaymentMethods((prev) =>
      prev.map((pm) => ({
        ...pm,
        isDefault: pm.id === id,
      }))
    )
  }, [])

  const getDefaultPaymentMethod = useCallback(() => {
    return paymentMethods.find((pm) => pm.isDefault) || paymentMethods[0] || null
  }, [paymentMethods])

  const getAddressById = useCallback((id) => {
    return addresses.find((addr) => String(getAddressId(addr)) === String(id))
  }, [addresses])

  const getPaymentMethodById = useCallback((id) => {
    return paymentMethods.find((pm) => pm.id === id)
  }, [paymentMethods])

  // Favorites functions - memoized with useCallback
  const addFavorite = useCallback((restaurant) => {
    setFavorites((prev) => {
      if (!prev.find(fav => fav.slug === restaurant.slug)) {
        return [...prev, restaurant]
      }
      return prev
    })
  }, [])

  const removeFavorite = useCallback((slug) => {
    setFavorites((prev) => prev.filter(fav => fav.slug !== slug))
  }, [])

  const isFavorite = useCallback((slug) => {
    return favorites.some(fav => fav.slug === slug)
  }, [favorites])

  const getFavorites = useCallback(() => {
    return favorites
  }, [favorites])

  // Dish favorites functions - memoized with useCallback
  const addDishFavorite = useCallback((dish) => {
    setDishFavorites((prev) => {
      if (!prev.find(fav => fav.id === dish.id && fav.restaurantId === dish.restaurantId)) {
        return [...prev, dish]
      }
      return prev
    })
  }, [])

  const removeDishFavorite = useCallback((dishId, restaurantId) => {
    setDishFavorites((prev) => 
      prev.filter(fav => !(fav.id === dishId && fav.restaurantId === restaurantId))
    )
  }, [])

  const isDishFavorite = useCallback((dishId, restaurantId) => {
    return dishFavorites.some(fav => fav.id === dishId && fav.restaurantId === restaurantId)
  }, [dishFavorites])

  const getDishFavorites = useCallback(() => {
    return dishFavorites
  }, [dishFavorites])

  // User profile functions - memoized with useCallback
  const updateUserProfile = useCallback((updatedProfile) => {
    setUserProfile((prev) => ({ ...prev, ...updatedProfile }))
  }, [])

  // Memoize the context value to prevent unnecessary re-renders
  const value = useMemo(
    () => ({
      userProfile,
      loading,
      updateUserProfile,
      addresses,
      paymentMethods,
      favorites,
      vegMode,
      setVegMode,
      vegModeOption,
      setVegModeOption,
      orderType,
      setOrderType,
      addAddress,
      updateAddress,
      deleteAddress,
      setDefaultAddress,
      getDefaultAddress,
      getAddressById,
      addPaymentMethod,
      updatePaymentMethod,
      deletePaymentMethod,
      setDefaultPaymentMethod,
      getDefaultPaymentMethod,
      getPaymentMethodById,
      addFavorite,
      removeFavorite,
      isFavorite,
      getFavorites,
      dishFavorites,
      addDishFavorite,
      removeDishFavorite,
      isDishFavorite,
      getDishFavorites,
      isAuthenticated,
    }),
    [
      userProfile,
      loading,
      updateUserProfile,
      addresses,
      paymentMethods,
      favorites,
      dishFavorites,
      vegMode,
      setVegMode,
      vegModeOption,
      setVegModeOption,
      orderType,
      setOrderType,
      addAddress,
      updateAddress,
      deleteAddress,
      setDefaultAddress,
      getDefaultAddress,
      getAddressById,
      addPaymentMethod,
      updatePaymentMethod,
      deletePaymentMethod,
      setDefaultPaymentMethod,
      getDefaultPaymentMethod,
      getPaymentMethodById,
      addFavorite,
      removeFavorite,
      isFavorite,
      getFavorites,
      addDishFavorite,
      removeDishFavorite,
      isDishFavorite,
      getDishFavorites,
      isAuthenticated,
    ]
  )

  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>
}

export function useProfile() {
  const context = useContext(ProfileContext)
  if (!context) {
    // Return fallback values instead of throwing error
    // This prevents crashes when ProfileProvider is not available
    debugWarn("useProfile called outside ProfileProvider - using fallback values")
    return {
      userProfile: null,
      loading: false,
      updateUserProfile: () => debugWarn("ProfileProvider not available"),
      addresses: [],
      paymentMethods: [],
      favorites: [],
      addAddress: () => debugWarn("ProfileProvider not available"),
      updateAddress: () => debugWarn("ProfileProvider not available"),
      deleteAddress: () => debugWarn("ProfileProvider not available"),
      setDefaultAddress: () => debugWarn("ProfileProvider not available"),
      getDefaultAddress: () => null,
      getAddressById: () => null,
      addPaymentMethod: () => debugWarn("ProfileProvider not available"),
      updatePaymentMethod: () => debugWarn("ProfileProvider not available"),
      deletePaymentMethod: () => debugWarn("ProfileProvider not available"),
      setDefaultPaymentMethod: () => debugWarn("ProfileProvider not available"),
      getDefaultPaymentMethod: () => null,
      getPaymentMethodById: () => null,
      addFavorite: () => debugWarn("ProfileProvider not available"),
      removeFavorite: () => debugWarn("ProfileProvider not available"),
      isFavorite: () => false,
      getFavorites: () => [],
      dishFavorites: [],
      addDishFavorite: () => debugWarn("ProfileProvider not available"),
      removeDishFavorite: () => debugWarn("ProfileProvider not available"),
      isDishFavorite: () => false,
      getDishFavorites: () => [],
      vegMode: false,
      setVegMode: () => debugWarn("ProfileProvider not available"),
      vegModeOption: "all",
      setVegModeOption: () => debugWarn("ProfileProvider not available"),
      orderType: "delivery",
      setOrderType: () => debugWarn("ProfileProvider not available"),
      isAuthenticated: false
    }
  }
  return context
}


